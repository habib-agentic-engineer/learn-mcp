import type { Auth } from "./auth";
import { roleFromMember, type Role } from "./identity";

// Reads who belongs to a company from the auth database (D1). Only the
// list_company_members tool uses it, and only after checking the caller is an
// admin of that same company.

export interface CompanyMember {
  userId: string;
  name: string;
  email: string;
  role: Role;
}

export interface MemberDirectory {
  list(orgId: string, limit: number): Promise<{ members: CompanyMember[]; total: number }>;
}

// The auth instance is built only when the directory is used, so requests that
// never list members do not pay for a second Better Auth start-up.
export function createMemberDirectory(getAuth: () => Auth): MemberDirectory {
  return {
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
