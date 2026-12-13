import type { Auth } from "./auth";
import { roleFromMember, type Role } from "./tenant";

// Who belongs to a company, in the auth database (D1). The company is always
// passed in from the tenant context, and the tools check the caller's role
// before they call anything that lists or changes other people.
//
// It writes through Better Auth's database adapter, not the organization
// plugin's endpoints: those expect a browser session, and a connector has only
// an OAuth token.

const INVITATION_MS = 48 * 60 * 60 * 1000;

export interface CompanyMember {
  userId: string;
  name: string;
  email: string;
  role: Role;
}

type Failure = { ok: false; reason: string };

export interface MemberDirectory {
  companiesOf(userId: string): Promise<{ orgId: string; name: string; role: Role }[]>;
  invite(orgId: string, inviterId: string, email: string, role: Role): Promise<Failure | { ok: true; email: string; role: Role; link: string; expiresAt: string }>;
  remove(orgId: string, callerId: string, email: string): Promise<Failure | { ok: true; email: string; removed: boolean; invitationsCancelled: number }>;
  list(orgId: string, limit: number): Promise<{ members: CompanyMember[]; total: number }>;
}

// The auth instance is built only when the directory is used, so requests that
// never list members do not pay for a second Better Auth start-up.
export function createMemberDirectory(getAuth: () => Auth, baseURL: string): MemberDirectory {
  const database = async () => (await getAuth().$context).adapter;

  return {
    async companiesOf(userId) {
      const adapter = await database();
      const rows = await adapter.findMany<{ organizationId: string; role: string }>({ model: "member", where: [{ field: "userId", value: userId }] });
      if (rows.length === 0) return [];
      const orgs = await adapter.findMany<{ id: string; name: string }>({
        model: "organization",
        where: [{ field: "id", operator: "in", value: rows.map((r) => r.organizationId) }],
      });
      const names = new Map(orgs.map((o) => [o.id, o.name]));
      return rows.map((r) => ({ orgId: r.organizationId, name: names.get(r.organizationId) ?? "(unnamed)", role: roleFromMember(r.role) }));
    },

    async invite(orgId, inviterId, email, role) {
      const adapter = await database();
      const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
      if (user) {
        const member = await adapter.findOne({ model: "member", where: [{ field: "organizationId", value: orgId }, { field: "userId", value: user.id }] });
        if (member) return { ok: false, reason: `${email} is already a member of your company.` };
      }
      // Inviting again replaces the open invitation, so there is only ever one.
      await adapter.deleteMany({ model: "invitation", where: [{ field: "organizationId", value: orgId }, { field: "email", value: email }] });
      const expiresAt = new Date(Date.now() + INVITATION_MS);
      const invitation = await adapter.create<Record<string, unknown>, { id: string }>({
        model: "invitation",
        data: { organizationId: orgId, email, role, status: "pending", expiresAt, createdAt: new Date(), inviterId },
      });
      return { ok: true, email, role, link: `${baseURL}/invitations?id=${encodeURIComponent(invitation.id)}`, expiresAt: expiresAt.toISOString() };
    },

    async remove(orgId, callerId, email) {
      const adapter = await database();
      const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
      // The caller is an admin, so refusing self-removal means a company can
      // never lose its last admin this way.
      if (user?.id === callerId) return { ok: false, reason: "You cannot remove yourself. Ask another admin." };

      const invitations = [{ field: "organizationId", value: orgId }, { field: "email", value: email }, { field: "status", value: "pending" }];
      const invitationsCancelled = await adapter.count({ model: "invitation", where: invitations });
      await adapter.deleteMany({ model: "invitation", where: invitations });

      const membership = user ? [{ field: "organizationId", value: orgId }, { field: "userId", value: user.id }] : null;
      const removed = membership !== null && (await adapter.findOne({ model: "member", where: membership })) !== null;
      if (removed) await adapter.deleteMany({ model: "member", where: membership });
      if (!removed && invitationsCancelled === 0) return { ok: false, reason: `${email} is not a member of your company and has no open invitation.` };
      return { ok: true, email, removed, invitationsCancelled };
    },

    async list(orgId, limit) {
      const { adapter } = await getAuth().$context;
      const where = [{ field: "organizationId", value: orgId }];
      const [rows, total] = await Promise.all([
        adapter.findMany<{ userId: string; role: string }>({ model: "member", where, limit, sortBy: { field: "createdAt", direction: "asc" } }),
        adapter.count({ model: "member", where }),
      ]);
      if (rows.length === 0) return { members: [], total };
      const users = await adapter.findMany<{ id: string; name: string; email: string }>({
        model: "user",
        where: [{ field: "id", operator: "in", value: rows.map((r) => r.userId) }],
      });
      const byId = new Map(users.map((u) => [u.id, u]));
      const members = rows.flatMap((row) => {
        const user = byId.get(row.userId);
        return user ? [{ userId: user.id, name: user.name, email: user.email, role: roleFromMember(row.role) }] : [];
      });
      return { members, total };
    },
  };
}
