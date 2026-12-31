import type { FastifyRequest } from "fastify";
import type { DbContext } from "../db.js";
import { forbidden, unauthorized } from "../lib/errors.js";

export type Role = "super_admin" | "client_admin" | "client_viewer";

export type Permission =
  | "company.manage" | "branches.manage" | "users.manage" | "cameras.manage" | "cameras.view"
  | "alerts.manage" | "alerts.view" | "reports.view" | "billing.manage" | "support.manage" | "audit.view"
  /** Kitchen hygiene: set up schedules and checklists / fill them in and review photos. */
  | "hygiene.manage" | "hygiene.record";

/** Source of truth for permission checks. Mirrors the user_roles catalogue seed. */
export const ROLE_PERMISSIONS: Record<Exclude<Role, "super_admin">, readonly Permission[]> = {
  client_admin: ["company.manage", "branches.manage", "users.manage", "cameras.manage", "cameras.view",
    "alerts.manage", "alerts.view", "reports.view", "billing.manage", "support.manage", "audit.view",
    "hygiene.manage", "hygiene.record"],
  client_viewer: ["cameras.view", "alerts.view", "reports.view"],
};

/** Extra permissions a Client Admin may explicitly grant to a Viewer. */
export const VIEWER_GRANTABLE: readonly Permission[] = ["alerts.manage", "cameras.manage", "billing.manage", "support.manage", "hygiene.record", "hygiene.manage"];

/** Fixed permission sets for people who work at given locations. Stored in extra_permissions, so every check stays the same. */
export const POSITIONS = {
  location_manager: ["alerts.manage", "support.manage", "hygiene.record", "hygiene.manage"],
  supervisor: ["alerts.manage", "hygiene.record"],
} as const satisfies Record<string, readonly Permission[]>;
export type Position = keyof typeof POSITIONS;

export type Auth = {
  sessionId: string;
  userId: string;
  tenantId: string | null;
  role: Role;
  email: string;
  fullName: string;
  permissions: ReadonlySet<Permission>;
  csrfToken: string;
  /** Two-factor sign-in is turned on for this user. */
  totpEnabled: boolean;
  /** Policy (company or platform) requires two-factor sign-in for this user. */
  mfaRequired: boolean;
};

/** Required but not yet set up: the session may only reach the 2FA setup routes. */
export const mfaSetupPending = (a: Auth) => a.mfaRequired && !a.totpEnabled;

export function permissionsFor(role: Role, extra: unknown): Set<Permission> {
  if (role === "super_admin") return new Set();
  const set = new Set<Permission>(ROLE_PERMISSIONS[role]);
  if (role === "client_viewer" && Array.isArray(extra)) {
    for (const p of extra) if (VIEWER_GRANTABLE.includes(p as Permission)) set.add(p as Permission);
  }
  return set;
}

export function requireAuth(req: FastifyRequest): Auth {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

export function requireSuperAdmin(req: FastifyRequest): Auth {
  const a = requireAuth(req);
  if (a.role !== "super_admin") throw forbidden();
  return a;
}

/** Requires a tenant user (admin or viewer) holding the permission. Super Admin uses platform routes. */
export function requireTenantPermission(req: FastifyRequest, perm: Permission): Auth & { tenantId: string } {
  const a = requireAuth(req);
  if (!a.tenantId || a.role === "super_admin") throw forbidden("This action is only available inside a client account");
  if (!a.permissions.has(perm)) throw forbidden();
  return a as Auth & { tenantId: string };
}

export function dbContext(a: Auth): DbContext {
  return { tenantId: a.tenantId, userId: a.userId, isPlatformAdmin: a.role === "super_admin" };
}
