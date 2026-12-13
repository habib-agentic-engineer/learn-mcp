import { env } from "cloudflare:workers";
import { createAuth, requireSecret } from "./auth";

// Better Auth needs the D1 binding and secrets, which exist only per request on
// Workers, so the instance is built on demand and never stored in a variable
// that outlives the request.
export function getAuth() {
  return createAuth({
    database: env.DB,
    baseURL: env.BETTER_AUTH_URL,
    secret: requireSecret(env.BETTER_AUTH_SECRET),
  });
}
