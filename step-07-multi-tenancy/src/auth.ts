import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource, isClientMetadataHostAllowed } from "./cimd-fetch";

// This file builds the auth server. It must not import "cloudflare:workers",
// because the Better Auth CLI loads it in Node to generate the D1 schema
// (auth.cli.ts). The Worker passes its D1 binding in through worker-auth.ts.

// The company a token was issued for travels in this access-token claim. The
// name is a URL so it can never collide with a standard claim.
export const ORG_CLAIM = "https://stockroom.example/org_id";

// Better Auth quietly falls back to a secret that is published in its source
// when none is given, and its own check for that only runs when NODE_ENV is
// "production", which Workers does not set. A server signing with a public
// secret would let anyone forge sessions, so we refuse to start without a real
// one instead of trusting that guard.
export const MIN_SECRET_LENGTH = 32;
export function requireSecret(value: string | undefined): string {
  if (!value || value.length < MIN_SECRET_LENGTH || value.startsWith("better-auth-secret")) {
    throw new Error(
      `BETTER_AUTH_SECRET is missing or too weak. Set a random value of at least ${MIN_SECRET_LENGTH} characters: ` +
        "npx wrangler secret put BETTER_AUTH_SECRET (deployed) or .dev.vars (local).",
    );
  }
  return value;
}

export interface AuthConfig {
  database: BetterAuthOptions["database"];
  // The Worker's origin, with no path and no trailing slash. Better Auth adds
  // /api/auth. Local: http://localhost:8787. Deployed: the workers.dev URL.
  baseURL: string;
  secret: string;
}

// The hooks below need the auth instance they are part of. TypeScript cannot
// infer a type that depends on itself, so they use this narrow, explicit view of
// the three things they call.
interface AuthHandle {
  api: {
    createOrganization(args: { body: { name: string; slug: string; userId: string } }): Promise<unknown>;
    listOrganizations(args: { headers: Headers }): Promise<{ id: string }[]>;
  };
  $context: Promise<{
    adapter: {
      findOne<T>(args: { model: string; where: { field: string; value: string }[] }): Promise<T | null>;
    };
  }>;
}

export function createAuth({ database, baseURL, secret }: AuthConfig) {
  // The cast is safe: it only narrows the real instance to the calls we make.
  const self = (): AuthHandle => auth as unknown as AuthHandle;
  const auth = betterAuth({
    baseURL,
    secret,
    database,
    // Sign-in is email and password to keep the bootcamp free of external
    // accounts. Social login and company SSO plug in the same way (step 9 of
    // the README adds SSO).
    emailAndPassword: { enabled: true, minPasswordLength: 12 },
    // Brute-force protection. Better Auth turns rate limiting on only when
    // NODE_ENV is "production", which Workers does not set, so without this the
    // sign-in and sign-up endpoints would be unlimited. Counts live in D1 (the
    // rateLimit table) so every copy of the Worker shares them. Sign-in, sign-up
    // and password endpoints also get Better Auth's stricter built-in limits.
    rateLimit: { enabled: true, storage: "database", window: 60, max: 100 },
    advanced: {
      // Count by the address Cloudflare itself sets. The default header,
      // x-forwarded-for, is written by the client, so anyone could rotate it to
      // get a fresh allowance on every attempt.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    // The jwt plugin owns the signing key, so its own /token route is switched
    // off: a session JWT shares that key and must never pass as an access token.
    disabledPaths: ["/token"],
    databaseHooks: {
      user: {
        create: {
          // Every user belongs to a company from their very first sign-in.
          after: async (user): Promise<void> => {
            await self().api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                // Slugs are unique and lowercase. Derive one from the user id.
                slug: `personal-${user.id.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
                userId: user.id,
              },
            });
          },
        },
      },
      session: {
        create: {
          // Start each session in the user's company, so a user with a single
          // company never has to choose. Users with several choose in the
          // post-login step below.
          before: async (session): Promise<{ data: typeof session & { activeOrganizationId?: string } }> => {
            const { adapter } = await self().$context;
            const member = await adapter.findOne<{ organizationId: string }>({
              model: "member",
              where: [{ field: "userId", value: session.userId }],
            });
            return { data: { ...session, activeOrganizationId: member?.organizationId } };
          },
        },
      },
    },
    plugins: [
      // The creator of a company is its admin. Everyone added later is a member.
      // An invitation can be accepted only by a signed-in user with a VERIFIED
      // email equal to the invited one. The server sends no email, so today an
      // operator marks an address verified by hand (TENANCY.md).
      organization({ creatorRole: "admin", requireEmailVerificationOnInvitation: true }),
      jwt({ disableSettingJwtHeader: true }),
      // mcp() IS the OAuth server (do not add oauthProvider() as well). Tokens
      // are bound to this resource, which must equal the /mcp URL clients use.
      mcp({
        // People sign in and AI apps use the authorization code flow, refreshing
        // with a refresh token. client_credentials (no person involved) is on by
        // default; nothing here needs it, so it is off.
        grantTypes: ["authorization_code", "refresh_token"],
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${baseURL}/mcp`,
        postLogin: {
          // Only users who belong to several companies see the picker.
          page: "/select-company",
          shouldRedirect: async ({ session, headers, isContinuation }): Promise<boolean> => {
            const orgs = await self().api.listOrganizations({ headers });
            if (!orgs.some((org) => org.id === session.activeOrganizationId)) return true;
            return !isContinuation && orgs.length > 1;
          },
          // The chosen company becomes the consent reference, which then lands
          // in the access token. Re-check membership here: the client sends
          // /oauth2/continue, so nothing it says proves the user belongs.
          consentReferenceId: async ({ user, session }): Promise<string> => {
            const orgId = session.activeOrganizationId as string | undefined;
            if (!orgId) throw new Error("Choose a company before connecting.");
            const { adapter } = await self().$context;
            const member = await adapter.findOne({
              model: "member",
              where: [
                { field: "userId", value: user.id },
                { field: "organizationId", value: orgId },
              ],
            });
            if (!member) throw new Error("You are not a member of that company.");
            return orgId;
          },
        },
        // Put the company in the access token. The role is NOT put there: it is
        // read from the member table on every request, so a demotion applies at
        // once instead of when the token expires.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { [ORG_CLAIM]: referenceId } : {}),
      }),
      // Client ID Metadata Documents: the way Claude and ChatGPT identify
      // themselves. Dynamic Client Registration stays off (its default).
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
        isMetadataDocumentUrlAllowed: isClientMetadataHostAllowed,
      }),
    ],
  });
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
