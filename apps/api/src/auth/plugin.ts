import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { ANON_CONTEXT } from "../db.js";
import { HttpError } from "../lib/errors.js";
import { hmac, safeEqual, sha256 } from "../security/tokens.js";
import { dbContext, mfaSetupPending, permissionsFor, type Auth, type Role } from "./context.js";

declare module "fastify" {
  interface FastifyRequest {
    auth: Auth | null;
  }
}

export const sessionCookieName = (secure: boolean) => (secure ? "__Host-lm_session" : "lm_session");
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** Routes that may be called without a CSRF token (no session yet, or token-authenticated). */
const CSRF_EXEMPT = new Set([
  "/api/auth/login", "/api/auth/forgot-password", "/api/auth/reset-password", "/api/auth/accept-invite",
  "/api/public/demo-requests", "/api/auth/login/2fa",
]);
/** While two-factor setup is pending, a session may reach only these routes. */
const MFA_SETUP_ALLOWED = (url: string) =>
  url === "/api/auth/me" || url === "/api/auth/logout" || url.startsWith("/api/auth/2fa") || url.startsWith("/api/public/");

async function authPlugin(app: FastifyInstance) {
  const { config, db, settings } = app.deps;
  const cookieName = sessionCookieName(config.cookieSecure);

  app.decorateRequest("auth", null);

  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith("/api/")) return;

    // Origin check: reject cross-site state-changing requests outright.
    if (UNSAFE.has(req.method)) {
      const origin = req.headers.origin;
      if (origin && origin !== config.APP_ORIGIN) {
        throw new HttpError(403, "bad_origin", "Cross-origin request rejected");
      }
    }

    const token = req.cookies[cookieName];
    if (token) {
      const s = await settings.get();
      const row = (await db.tx(ANON_CONTEXT, (c) => c.query("SELECT * FROM auth_lookup_session($1)", [sha256(token)]))).rows[0];
      const idleMs = s["security.session_idle_minutes"] * 60_000;
      const valid =
        row &&
        row.user_status === "active" &&
        Date.now() - new Date(row.last_seen_at).getTime() < idleMs &&
        (row.tenant_id === null || (row.tenant_status === "active" && !row.tenant_deleted));

      if (valid) {
        req.auth = {
          sessionId: row.session_id,
          userId: row.user_id,
          tenantId: row.tenant_id,
          role: row.role as Role,
          email: row.email,
          fullName: row.full_name,
          permissions: permissionsFor(row.role, row.extra_permissions),
          csrfToken: hmac(config.SESSION_SECRET, `csrf:${row.session_id}`),
          totpEnabled: row.totp_enabled,
          mfaRequired: row.tenant_id === null ? s["security.require_2fa_super_admin"] === 1 : row.tenant_require_2fa,
        };
        // Sliding idle window; write at most once a minute.
        if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
          await db.tx(dbContext(req.auth), (c) => c.query("UPDATE user_sessions SET last_seen_at = now() WHERE id = $1", [row.session_id]));
        }
      } else {
        if (row) {
          // Expired by idleness, user disabled, or tenant suspended: revoke for good.
          await db.tx(
            { tenantId: row.tenant_id, userId: row.user_id, isPlatformAdmin: row.tenant_id === null },
            (c) => c.query("UPDATE user_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [row.session_id]),
          );
        }
        reply.clearCookie(cookieName, { path: "/" });
      }
    }

    if (UNSAFE.has(req.method) && req.auth && !CSRF_EXEMPT.has(req.routeOptions.url ?? "")) {
      const sent = req.headers["x-csrf-token"];
      if (typeof sent !== "string" || !safeEqual(sent, req.auth.csrfToken)) {
        throw new HttpError(403, "csrf_failed", "Security token missing or invalid. Reload the page and try again.");
      }
    }

    if (req.auth && mfaSetupPending(req.auth) && !MFA_SETUP_ALLOWED(req.routeOptions.url ?? req.url)) {
      throw new HttpError(403, "mfa_setup_required", "Set up two-factor sign-in to continue.");
    }
  });
}

export default fp(authPlugin, { name: "auth" });
