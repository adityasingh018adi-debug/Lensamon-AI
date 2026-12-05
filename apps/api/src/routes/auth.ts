import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ANON_CONTEXT, type DbContext } from "../db.js";
import { audit } from "../lib/audit.js";
import { HttpError, badRequest, unauthorized } from "../lib/errors.js";
import { issueUserToken, resetLink } from "../lib/users.js";
import { hashPassword, passwordProblem, verifyPassword } from "../security/passwords.js";
import { hmac, randomToken, sha256 } from "../security/tokens.js";
import { dbContext, requireAuth } from "../auth/context.js";
import { sessionCookieName } from "../auth/plugin.js";

const email = z.string().trim().toLowerCase().email().max(254);
const INVALID = "Invalid email or password.";

export default async function authRoutes(app: FastifyInstance) {
  const { config, db, settings, mailer } = app.deps;
  const cookieName = sessionCookieName(config.cookieSecure);
  const reqMeta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers["user-agent"] ?? null });

  const recordAttempt = (addr: string, ip: string, success: boolean, reason: string) =>
    db.tx(ANON_CONTEXT, (c) =>
      c.query("INSERT INTO login_attempts (email, ip, success, reason) VALUES ($1, $2, $3, $4)", [addr, ip, success, reason]));

  // ---------------------------------------------------------------- login
  app.post("/login", {
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const body = z.object({ email, password: z.string().min(1).max(256) }).parse(req.body);
    const s = await settings.get();
    const user = (await db.tx(ANON_CONTEXT, (c) => c.query("SELECT * FROM auth_find_user_for_login($1)", [body.email]))).rows[0];

    if (!user || user.status !== "active" || !user.password_hash || user.tenant_deleted) {
      await verifyPassword(null, body.password); // equalise timing
      await recordAttempt(body.email, req.ip, false, user ? `status:${user.status}` : "unknown_email");
      throw unauthorized(INVALID, "invalid_credentials");
    }

    const ctx: DbContext = { tenantId: user.tenant_id, userId: user.id, isPlatformAdmin: user.tenant_id === null };

    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      await recordAttempt(body.email, req.ip, false, "locked");
      throw new HttpError(429, "account_locked",
        "Too many failed attempts. This account is temporarily locked. Try again later or reset your password.");
    }

    const ok = await verifyPassword(user.password_hash, body.password);
    if (!ok) {
      await db.tx(ctx, async (c) => {
        await c.query(
          `UPDATE tenant_users SET failed_login_count = failed_login_count + 1,
             locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
           WHERE id = $1`,
          [user.id, s["security.max_failed_logins"], s["security.lockout_minutes"]]);
        await audit(c, { tenantId: user.tenant_id, actorUserId: user.id, actorRole: user.role, action: "auth.login_failed", ...reqMeta(req) });
      });
      await recordAttempt(body.email, req.ip, false, "bad_password");
      throw unauthorized(INVALID, "invalid_credentials");
    }

    if (user.tenant_id && user.tenant_status !== "active") {
      await recordAttempt(body.email, req.ip, false, "tenant_suspended");
      throw new HttpError(403, "account_suspended", "This company account is suspended. Please contact Lensmon AI support.");
    }

    const token = randomToken(32);
    const session = await db.tx(ctx, async (c) => {
      await c.query("UPDATE tenant_users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1", [user.id]);
      const r = await c.query(
        `INSERT INTO user_sessions (token_hash, user_id, tenant_id, expires_at, ip, user_agent)
         VALUES ($1, $2, $3, now() + make_interval(hours => $4), $5, $6) RETURNING id, expires_at`,
        [sha256(token), user.id, user.tenant_id, s["security.session_absolute_hours"], req.ip, req.headers["user-agent"]?.slice(0, 400) ?? null]);
      await audit(c, { tenantId: user.tenant_id, actorUserId: user.id, actorRole: user.role, action: "auth.login", ...reqMeta(req) });
      return r.rows[0];
    });
    await recordAttempt(body.email, req.ip, true, "ok");

    reply.setCookie(cookieName, token, {
      path: "/", httpOnly: true, secure: config.cookieSecure, sameSite: "lax", expires: new Date(session.expires_at),
    });
    return {
      user: { id: user.id, email: body.email, fullName: user.full_name, role: user.role, tenantId: user.tenant_id },
      csrfToken: hmac(config.SESSION_SECRET, `csrf:${session.id}`),
    };
  });

  // ---------------------------------------------------------------- logout
  app.post("/logout", async (req, reply) => {
    if (req.auth) {
      const a = req.auth;
      await db.tx(dbContext(a), async (c) => {
        await c.query("UPDATE user_sessions SET revoked_at = now() WHERE id = $1", [a.sessionId]);
        await audit(c, { tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, action: "auth.logout", ...reqMeta(req) });
      });
    }
    reply.clearCookie(cookieName, { path: "/" });
    return { ok: true };
  });

  // ---------------------------------------------------------------- me
  app.get("/me", async (req) => {
    const a = requireAuth(req);
    let tenant = null;
    let subscription = null;
    if (a.tenantId) {
      ({ tenant, subscription } = await db.tx(dbContext(a), async (c) => ({
        tenant: (await c.query("SELECT id, name, slug, status FROM tenants WHERE id = $1", [a.tenantId])).rows[0] ?? null,
        subscription: (await c.query(
          `SELECT s.status, s.billing_cycle, s.camera_limit + s.extra_cameras AS camera_limit, s.current_period_end,
                  s.trial_ends_at, p.name AS plan_name, p.code AS plan_code
           FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
           WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 1`, [a.tenantId])).rows[0] ?? null,
      })));
    }
    return {
      user: { id: a.userId, email: a.email, fullName: a.fullName, role: a.role, tenantId: a.tenantId,
        permissions: [...a.permissions] },
      tenant,
      subscription,
      csrfToken: a.csrfToken,
      demoMode: config.DEMO_MODE,
    };
  });

  // ---------------------------------------------------------------- forgot / reset
  app.post("/forgot-password", {
    config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
  }, async (req, reply) => {
    const body = z.object({ email }).parse(req.body);
    const user = (await db.tx(ANON_CONTEXT, (c) => c.query("SELECT * FROM auth_find_user_for_login($1)", [body.email]))).rows[0];
    if (user && user.status === "active" && !user.tenant_deleted) {
      const token = await db.tx({ tenantId: user.tenant_id, userId: user.id, isPlatformAdmin: user.tenant_id === null }, async (c) => {
        const t = await issueUserToken(c, { id: user.id, tenantId: user.tenant_id }, "reset");
        await audit(c, { tenantId: user.tenant_id, actorUserId: user.id, actorRole: user.role, action: "auth.password_reset_requested", ...reqMeta(req) });
        return t;
      });
      await mailer.send({
        to: body.email,
        subject: "Reset your Lensmon AI password",
        text: `Hello ${user.full_name},\n\nUse this link within 30 minutes to set a new password:\n${resetLink(config.APP_ORIGIN, token)}\n\nIf you did not request this, you can ignore this email.\n\nLensmon AI`,
      });
    }
    // Same response whether or not the account exists.
    reply.status(202);
    return { ok: true, message: "If an account exists for this email, a reset link has been sent." };
  });

  const completeToken = async (req: FastifyRequest, reply: FastifyReply, expected: "reset" | "invite") => {
    const body = z.object({ token: z.string().min(20).max(200), password: z.string().max(256) }).parse(req.body);
    const t = (await db.tx(ANON_CONTEXT, (c) => c.query("SELECT * FROM auth_find_reset_token($1)", [sha256(body.token)]))).rows[0];
    if (!t || t.purpose !== expected) throw badRequest("This link is invalid or has expired. Request a new one.", "invalid_token");
    const ctx: DbContext = { tenantId: t.tenant_id, userId: t.user_id, isPlatformAdmin: t.tenant_id === null };
    const user = (await db.tx(ctx, (c) => c.query("SELECT email, role FROM tenant_users WHERE id = $1", [t.user_id]))).rows[0];
    const problem = passwordProblem(body.password, user.email);
    if (problem) throw badRequest(problem, "weak_password");
    const hashed = await hashPassword(body.password);
    await db.tx(ctx, async (c) => {
      const used = await c.query("UPDATE password_reset_tokens SET used_at = now() WHERE id = $1 AND used_at IS NULL", [t.token_id]);
      if (used.rowCount !== 1) throw badRequest("This link has already been used.", "invalid_token");
      await c.query(
        `UPDATE tenant_users SET password_hash = $2, password_changed_at = now(), failed_login_count = 0, locked_until = NULL,
           status = CASE WHEN status = 'invited' THEN 'active' ELSE status END
         WHERE id = $1`, [t.user_id, hashed]);
      await c.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [t.user_id]);
      await audit(c, { tenantId: t.tenant_id, actorUserId: t.user_id, actorRole: user.role,
        action: expected === "invite" ? "auth.invite_accepted" : "auth.password_reset", ...reqMeta(req) });
    });
    reply.clearCookie(cookieName, { path: "/" });
    return { ok: true };
  };

  app.post("/reset-password", { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
    (req, reply) => completeToken(req, reply, "reset"));
  app.post("/accept-invite", { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
    (req, reply) => completeToken(req, reply, "invite"));

  // ---------------------------------------------------------------- change password
  app.post("/change-password", async (req) => {
    const a = requireAuth(req);
    const body = z.object({ currentPassword: z.string().max(256), newPassword: z.string().max(256) }).parse(req.body);
    const row = (await db.tx(dbContext(a), (c) => c.query("SELECT password_hash FROM tenant_users WHERE id = $1", [a.userId]))).rows[0];
    if (!(await verifyPassword(row?.password_hash, body.currentPassword))) throw badRequest("Current password is incorrect.", "invalid_credentials");
    const problem = passwordProblem(body.newPassword, a.email);
    if (problem) throw badRequest(problem, "weak_password");
    const hashed = await hashPassword(body.newPassword);
    await db.tx(dbContext(a), async (c) => {
      await c.query("UPDATE tenant_users SET password_hash = $2, password_changed_at = now() WHERE id = $1", [a.userId, hashed]);
      // Sign out every other session.
      await c.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL", [a.userId, a.sessionId]);
      await audit(c, { tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, action: "auth.password_changed", ...reqMeta(req) });
    });
    return { ok: true };
  });
}
