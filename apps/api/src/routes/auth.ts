import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ANON_CONTEXT, SYSTEM_CONTEXT, type DbContext } from "../db.js";
import { forgetDevices } from "../push/service.js";
import { audit } from "../lib/audit.js";
import { HttpError, badRequest, unauthorized } from "../lib/errors.js";
import { issueUserToken, resetLink } from "../lib/users.js";
import { hashPassword, passwordProblem, verifyPassword } from "../security/passwords.js";
import { hmac, randomToken, sha256 } from "../security/tokens.js";
import { dbContext, requireAuth } from "../auth/context.js";
import { sessionCookieName } from "../auth/plugin.js";
import { hashRecoveryCode, openTotpSecret, verifyTotp } from "../security/totp.js";
import { sendSecurityEmail } from "../lib/security-email.js";
import { deviceName } from "../lib/device.js";
import mfaRoutes from "./mfa.js";

const MAX_CHALLENGE_ATTEMPTS = 5;

const email = z.string().trim().toLowerCase().email().max(254);
// One answer for a wrong password, an unknown email and a locked account, so nobody can find out who has an account.
const INVALID = "Invalid email or password. After several wrong tries, sign-in is paused for a while: wait, or reset your password.";

export default async function authRoutes(app: FastifyInstance) {
  const { config, db, settings, mailer, vault } = app.deps;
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
      await verifyPassword(null, body.password); // equalise timing
      await recordAttempt(body.email, req.ip, false, "locked");
      throw unauthorized(INVALID, "invalid_credentials");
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

    if (user.totp_enabled) {
      // Password accepted; the session starts only after the second factor (POST /login/2fa).
      const challenge = randomToken(32);
      await db.tx(SYSTEM_CONTEXT, async (c) => {
        await c.query("DELETE FROM mfa_challenges WHERE user_id = $1 AND (used_at IS NOT NULL OR expires_at < now())", [user.id]);
        await c.query("INSERT INTO mfa_challenges (token_hash, user_id, ip, expires_at) VALUES ($1, $2, $3, now() + interval '5 minutes')",
          [sha256(challenge), user.id, req.ip]);
      });
      await recordAttempt(body.email, req.ip, false, "mfa_pending");
      return { mfaRequired: true, challenge };
    }

    await recordAttempt(body.email, req.ip, true, "ok");
    return startSession(req, reply, { ...user, email: body.email }, "password");
  });

  type SessionUser = { id: string; tenant_id: string | null; role: string; full_name: string; email: string };
  async function startSession(req: FastifyRequest, reply: FastifyReply, user: SessionUser, method: "password" | "totp" | "recovery_code") {
    const s = await settings.get();
    const ctx: DbContext = { tenantId: user.tenant_id, userId: user.id, isPlatformAdmin: user.tenant_id === null };
    const token = randomToken(32);
    const device = deviceName(req.headers["user-agent"]);
    const { session, newDevice } = await db.tx(ctx, async (c) => {
      const before = (await c.query("SELECT DISTINCT user_agent FROM user_sessions WHERE user_id = $1", [user.id])).rows;
      await c.query("UPDATE tenant_users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1", [user.id]);
      const r = await c.query(
        `INSERT INTO user_sessions (token_hash, user_id, tenant_id, expires_at, ip, user_agent)
         VALUES ($1, $2, $3, now() + make_interval(hours => $4), $5, $6) RETURNING id, expires_at`,
        [sha256(token), user.id, user.tenant_id, s["security.session_absolute_hours"], req.ip, req.headers["user-agent"]?.slice(0, 400) ?? null]);
      await audit(c, { tenantId: user.tenant_id, actorUserId: user.id, actorRole: user.role, action: "auth.login", ...reqMeta(req), metadata: { method } });
      return { session: r.rows[0], newDevice: before.length > 0 && !before.some((x) => deviceName(x.user_agent) === device) };
    });
    // Not awaited: signing in must not wait for the mail server.
    if (newDevice) void sendSecurityEmail(mailer, user.email, user.full_name, "new sign-in",
      `Your Lensmon AI account was signed in to from a new device: ${device} (IP ${req.ip}).\n\nIf this was you, there is nothing to do. If not, reset your password now and sign out the device in Settings.`);
    reply.setCookie(cookieName, token, {
      path: "/", httpOnly: true, secure: config.cookieSecure, sameSite: "lax", expires: new Date(session.expires_at),
    });
    return {
      user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role, tenantId: user.tenant_id },
      csrfToken: hmac(config.SESSION_SECRET, `csrf:${session.id}`),
    };
  }

  // ---------------------------------------------------------------- login, second step
  app.post("/login/2fa", {
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const body = z.object({
      challenge: z.string().min(20).max(200),
      code: z.string().trim().max(20).optional(),
      recoveryCode: z.string().trim().max(40).optional(),
    }).refine((b) => !!b.code !== !!b.recoveryCode, "Enter either a code from your app or a recovery code").parse(req.body);
    const s = await settings.get();
    const expired = () => unauthorized("This sign-in has expired. Enter your email and password again.", "mfa_challenge_expired");

    const found = await db.tx(SYSTEM_CONTEXT, async (c) => {
      const ch = (await c.query(
        `SELECT id, user_id, attempts FROM mfa_challenges
         WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE`, [sha256(body.challenge)])).rows[0];
      if (!ch || ch.attempts >= MAX_CHALLENGE_ATTEMPTS) return null;
      const u = (await c.query(
        `SELECT u.id, u.tenant_id, u.role, u.full_name, u.email, u.status, u.locked_until, u.totp_enabled, u.totp_secret_enc,
                u.totp_last_step, t.status AS tenant_status, (t.deleted_at IS NOT NULL) AS tenant_deleted
         FROM tenant_users u LEFT JOIN tenants t ON t.id = u.tenant_id
         WHERE u.id = $1 AND u.deleted_at IS NULL`, [ch.user_id])).rows[0];
      return u ? { ch, u } : null;
    });
    if (!found) throw expired();
    const { ch, u } = found;
    if (u.status !== "active" || !u.totp_enabled || u.tenant_deleted || (u.tenant_id && u.tenant_status !== "active")) throw expired();
    if (u.locked_until && new Date(u.locked_until) > new Date()) {
      throw new HttpError(429, "account_locked", "Too many failed attempts. This account is temporarily locked. Try again later or reset your password.");
    }

    const ctx: DbContext = { tenantId: u.tenant_id, userId: u.id, isPlatformAdmin: u.tenant_id === null };
    const result = await db.tx(ctx, async (c) => {
      if (body.code) {
        const step = verifyTotp(openTotpSecret(vault, u.id, u.totp_secret_enc), body.code, u.totp_last_step === null ? null : Number(u.totp_last_step));
        if (step === null) return null;
        // Compare-and-set, so two requests with the same code cannot both pass.
        const upd = await c.query("UPDATE tenant_users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)", [u.id, step]);
        return upd.rowCount === 1 ? "totp" as const : null;
      }
      const used = await c.query(
        "UPDATE mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id",
        [u.id, hashRecoveryCode(body.recoveryCode!)]);
      return used.rowCount === 1 ? "recovery_code" as const : null;
    });

    if (!result) {
      await db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = $1", [ch.id]));
      await db.tx(ctx, async (c) => {
        await c.query(
          `UPDATE tenant_users SET failed_login_count = failed_login_count + 1,
             locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
           WHERE id = $1`, [u.id, s["security.max_failed_logins"], s["security.lockout_minutes"]]);
        await audit(c, { tenantId: u.tenant_id, actorUserId: u.id, actorRole: u.role, action: "auth.2fa_failed", ...reqMeta(req),
          metadata: { method: body.code ? "totp" : "recovery_code" } });
      });
      await recordAttempt(u.email, req.ip, false, "bad_2fa_code");
      throw unauthorized("That code is not correct. Check the time on your phone and try the newest code.", "invalid_2fa_code");
    }

    await db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE mfa_challenges SET used_at = now() WHERE id = $1", [ch.id]));
    await recordAttempt(u.email, req.ip, true, result === "totp" ? "ok_2fa" : "ok_recovery_code");
    if (result === "recovery_code") {
      const left = (await db.tx(ctx, (c) => c.query("SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL", [u.id]))).rows[0].n;
      await sendSecurityEmail(mailer, u.email, u.full_name, "A recovery code was used to sign in",
        `A one-time recovery code was used to sign in to your Lensmon AI account. ${left} recovery codes are left.\n\nIf this was not you, reset your password now and contact your administrator.`);
    }
    return startSession(req, reply, u, result);
  });

  // ---------------------------------------------------------------- logout
  app.post("/logout", async (req, reply) => {
    if (req.auth) {
      const a = req.auth;
      await db.tx(dbContext(a), async (c) => {
        await c.query("UPDATE user_sessions SET revoked_at = now() WHERE id = $1", [a.sessionId]);
        await c.query("DELETE FROM push_subscriptions WHERE session_id = $1", [a.sessionId]);
        await audit(c, { tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, action: "auth.logout", ...reqMeta(req) });
      });
    }
    reply.clearCookie(cookieName, { path: "/" });
    return { ok: true };
  });

  // ---------------------------------------------------------------- me
  app.get("/me", async (req) => {
    const a = requireAuth(req);
    let tenant = null, person: { is_owner: boolean; position: string | null } | null = null;
    let subscription = null;
    const platformOwner = a.role === "super_admin" && (await db.tx(dbContext(a), (c) => c.query("SELECT 1 FROM platform_owner WHERE user_id = $1", [a.userId]))).rowCount === 1;
    if (a.tenantId) {
      ({ tenant, subscription, person } = await db.tx(dbContext(a), async (c) => ({
        person: (await c.query("SELECT is_owner, position FROM tenant_users WHERE id = $1", [a.userId])).rows[0] ?? null,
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
        permissions: [...a.permissions], isOwner: platformOwner || !!person?.is_owner, position: person?.position ?? null },
      tenant,
      subscription,
      csrfToken: a.csrfToken,
      demoMode: config.DEMO_MODE,
      security: { totpEnabled: a.totpEnabled, mfaRequired: a.mfaRequired, mfaSetupRequired: a.mfaRequired && !a.totpEnabled },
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
      // Not awaited: the response time must not show whether the account exists.
      void mailer.send({
        to: body.email,
        subject: "Reset your Lensmon AI password",
        text: `Hello ${user.full_name},\n\nUse this link within 30 minutes to set a new password:\n${resetLink(config.APP_ORIGIN, token)}\n\nIf you did not request this, you can ignore this email.\n\nLensmon AI`,
      }).catch((err) => req.log.error({ err }, "password reset email failed"));
    }
    // Same response whether or not the account exists.
    reply.status(202);
    return { ok: true, message: "If an account exists for this email, a reset link has been sent." };
  });

  const passwordChangedEmail = (to: string, name: string) => sendSecurityEmail(mailer, to, name, "password changed",
    "The password of your Lensmon AI account was changed, and your other devices were signed out.\n\nIf this was not you, reset your password now and contact your administrator.");

  const completeToken = async (req: FastifyRequest, reply: FastifyReply, expected: "reset" | "invite") => {
    const body = z.object({ token: z.string().min(20).max(200), password: z.string().max(256) }).parse(req.body);
    const t = (await db.tx(ANON_CONTEXT, (c) => c.query("SELECT * FROM auth_find_reset_token($1)", [sha256(body.token)]))).rows[0];
    if (!t || t.purpose !== expected) throw badRequest("This link is invalid or has expired. Request a new one.", "invalid_token");
    const ctx: DbContext = { tenantId: t.tenant_id, userId: t.user_id, isPlatformAdmin: t.tenant_id === null };
    const user = (await db.tx(ctx, (c) => c.query("SELECT email, role, full_name FROM tenant_users WHERE id = $1", [t.user_id]))).rows[0];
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
      await forgetDevices(c, t.user_id);
      await audit(c, { tenantId: t.tenant_id, actorUserId: t.user_id, actorRole: user.role,
        action: expected === "invite" ? "auth.invite_accepted" : "auth.password_reset", ...reqMeta(req) });
    });
    if (expected === "reset") void passwordChangedEmail(user.email, user.full_name);
    reply.clearCookie(cookieName, { path: "/" });
    return { ok: true };
  };

  app.post("/reset-password", { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
    (req, reply) => completeToken(req, reply, "reset"));
  app.post("/accept-invite", { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
    (req, reply) => completeToken(req, reply, "invite"));

  // ---------------------------------------------------------------- change password
  app.post("/change-password", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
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
      await forgetDevices(c, a.userId, a.sessionId);
      await audit(c, { tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, action: "auth.password_changed", ...reqMeta(req) });
    });
    void passwordChangedEmail(a.email, a.fullName);
    return { ok: true };
  });

  // ---------------------------------------------------------------- where I am signed in
  app.get("/sessions", async (req) => {
    const a = requireAuth(req);
    const idle = (await settings.get())["security.session_idle_minutes"];
    const rows = (await db.tx(dbContext(a), (c) => c.query(
      `SELECT id, created_at, last_seen_at, host(ip) AS ip, user_agent FROM user_sessions
       WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() AND last_seen_at > now() - make_interval(mins => $2)
       ORDER BY last_seen_at DESC LIMIT 50`, [a.userId, idle]))).rows;
    return { sessions: rows.map(({ user_agent, ...s }) => ({ ...s, device: deviceName(user_agent), current: s.id === a.sessionId })) };
  });

  /** Signs out one of my other devices, or all of them when no id is given. */
  app.post("/sessions/sign-out", async (req) => {
    const a = requireAuth(req);
    const { id } = z.object({ id: z.string().uuid().optional() }).parse(req.body ?? {});
    const signedOut = await db.tx(dbContext(a), async (c) => {
      const r = await c.query(
        `UPDATE user_sessions SET revoked_at = now()
         WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL AND ($3::uuid IS NULL OR id = $3) RETURNING id`, [a.userId, a.sessionId, id ?? null]);
      await c.query("DELETE FROM push_subscriptions WHERE session_id = ANY($1)", [r.rows.map((x) => x.id)]);
      if (r.rowCount) await audit(c, { tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, action: "auth.device_signed_out", ...reqMeta(req), metadata: { devices: r.rowCount } });
      return r.rowCount ?? 0;
    });
    return { signedOut };
  });

  await app.register(mfaRoutes, { prefix: "/2fa" });
}
