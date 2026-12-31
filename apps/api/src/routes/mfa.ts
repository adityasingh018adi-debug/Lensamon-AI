/**
 * Two-factor sign-in (TOTP) for the signed-in user: /api/auth/2fa/*.
 * Turning it on needs the password and then a code from the app; turning it off or new recovery
 * codes need the password and a current code (or a recovery code). Every change is audited and
 * emailed to the user.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { dbContext, requireAuth, type Auth } from "../auth/context.js";
import { forgetDevices } from "../push/service.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, forbidden } from "../lib/errors.js";
import { sendSecurityEmail } from "../lib/security-email.js";
import { verifyPassword } from "../security/passwords.js";
import {
  hashRecoveryCode, newRecoveryCodes, newTotpSecret, openTotpSecret, otpauthUri, sealTotpSecret, verifyTotp,
} from "../security/totp.js";

export default async function mfaRoutes(app: FastifyInstance) {
  const { db, vault, mailer } = app.deps;
  const meta = (req: FastifyRequest, a: Auth) => ({
    tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
  });
  const limit = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

  const loadUser = async (c: pg.PoolClient, a: Auth) => (await c.query(
    `SELECT id, email, full_name, password_hash, totp_enabled, totp_secret_enc, totp_pending_enc, totp_last_step, totp_enabled_at
     FROM tenant_users WHERE id = $1 FOR UPDATE`, [a.userId])).rows[0];

  async function checkPassword(c: pg.PoolClient, a: Auth, password: string) {
    const u = await loadUser(c, a);
    if (!u || !(await verifyPassword(u.password_hash, password))) throw badRequest("Password is incorrect.", "invalid_credentials");
    return u;
  }

  /** Accepts a current TOTP code (never one already used) or an unused recovery code. */
  async function checkSecondFactor(c: pg.PoolClient, u: { id: string; totp_secret_enc: Buffer; totp_last_step: string | null }, code: string) {
    const trimmed = code.trim();
    if (/^\d{6}$/.test(trimmed.replace(/\s+/g, ""))) {
      const step = verifyTotp(openTotpSecret(vault, u.id, u.totp_secret_enc), trimmed, u.totp_last_step === null ? null : Number(u.totp_last_step));
      if (step !== null) {
        const upd = await c.query("UPDATE tenant_users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)", [u.id, step]);
        if (upd.rowCount === 1) return "totp";
      }
    } else {
      const r = await c.query("UPDATE mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL", [u.id, hashRecoveryCode(trimmed)]);
      if (r.rowCount === 1) return "recovery_code";
    }
    throw badRequest("That code is not correct.", "invalid_2fa_code");
  }

  async function storeRecoveryCodes(c: pg.PoolClient, a: Auth) {
    const codes = newRecoveryCodes();
    await c.query("DELETE FROM mfa_recovery_codes WHERE user_id = $1", [a.userId]);
    for (const code of codes) {
      await c.query("INSERT INTO mfa_recovery_codes (user_id, tenant_id, code_hash) VALUES ($1, $2, $3)", [a.userId, a.tenantId, hashRecoveryCode(code)]);
    }
    return codes;
  }

  app.get("/", async (req) => {
    const a = requireAuth(req);
    return db.tx(dbContext(a), async (c) => {
      const u = (await c.query("SELECT totp_enabled, totp_enabled_at, totp_pending_enc IS NOT NULL AS pending FROM tenant_users WHERE id = $1", [a.userId])).rows[0];
      const left = (await c.query("SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL", [a.userId])).rows[0].n;
      return { enabled: u.totp_enabled, enabledAt: u.totp_enabled_at, setupPending: u.pending, required: a.mfaRequired, recoveryCodesLeft: u.totp_enabled ? left : 0 };
    });
  });

  // Step 1: password, then a new secret (shown once, as QR code and text).
  app.post("/setup", limit, async (req) => {
    const a = requireAuth(req);
    const body = z.object({ password: z.string().min(1).max(256) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const u = await checkPassword(c, a, body.password);
      if (u.totp_enabled) throw conflict("Two-factor sign-in is already on. Turn it off first to move it to a new phone.", "mfa_already_enabled");
      const secret = newTotpSecret();
      await c.query("UPDATE tenant_users SET totp_pending_enc = $2 WHERE id = $1", [a.userId, sealTotpSecret(vault, a.userId, secret)]);
      await audit(c, { ...meta(req, a), action: "auth.2fa_setup_started", targetType: "user", targetId: a.userId });
      return { secret, otpauthUri: otpauthUri(secret, a.email) };
    });
  });

  // Step 2: first code from the app turns it on and returns recovery codes (shown once).
  app.post("/enable", limit, async (req) => {
    const a = requireAuth(req);
    const body = z.object({ code: z.string().trim().max(20) }).parse(req.body);
    const out = await db.tx(dbContext(a), async (c) => {
      const u = await loadUser(c, a);
      if (u.totp_enabled) throw conflict("Two-factor sign-in is already on.", "mfa_already_enabled");
      if (!u.totp_pending_enc) throw badRequest("Start the setup again.", "mfa_setup_not_started");
      const secret = openTotpSecret(vault, a.userId, u.totp_pending_enc);
      const step = verifyTotp(secret, body.code, null);
      if (step === null) throw badRequest("That code is not correct. Check the time on your phone and try the newest code.", "invalid_2fa_code");
      await c.query(
        `UPDATE tenant_users SET totp_secret_enc = totp_pending_enc, totp_pending_enc = NULL, totp_enabled = true,
           totp_enabled_at = now(), totp_last_step = $2 WHERE id = $1`, [a.userId, step]);
      const codes = await storeRecoveryCodes(c, a);
      // Other sessions were signed in with the password alone: end them.
      await c.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL", [a.userId, a.sessionId]);
      await forgetDevices(c, a.userId, a.sessionId);
      await audit(c, { ...meta(req, a), action: "auth.2fa_enabled", targetType: "user", targetId: a.userId });
      return { codes, name: u.full_name };
    });
    await sendSecurityEmail(mailer, a.email, out.name, "two-factor sign-in turned on",
      "Two-factor sign-in was turned on for your Lensmon AI account. You will now need a code from your authenticator app when you sign in.\n\nIf this was not you, contact your administrator immediately.");
    return { recoveryCodes: out.codes };
  });

  app.post("/disable", limit, async (req) => {
    const a = requireAuth(req);
    const body = z.object({ password: z.string().min(1).max(256), code: z.string().trim().min(1).max(40) }).parse(req.body);
    if (a.mfaRequired) throw forbidden("Two-factor sign-in is required for your account and cannot be turned off.", "mfa_required");
    const name = await db.tx(dbContext(a), async (c) => {
      const u = await checkPassword(c, a, body.password);
      if (!u.totp_enabled) throw badRequest("Two-factor sign-in is not on.", "mfa_not_enabled");
      await checkSecondFactor(c, u, body.code);
      await c.query(
        `UPDATE tenant_users SET totp_enabled = false, totp_secret_enc = NULL, totp_pending_enc = NULL, totp_enabled_at = NULL,
           totp_last_step = NULL WHERE id = $1`, [a.userId]);
      await c.query("DELETE FROM mfa_recovery_codes WHERE user_id = $1", [a.userId]);
      await audit(c, { ...meta(req, a), action: "auth.2fa_disabled", targetType: "user", targetId: a.userId });
      return u.full_name as string;
    });
    await sendSecurityEmail(mailer, a.email, name, "two-factor sign-in turned off",
      "Two-factor sign-in was turned off for your Lensmon AI account. Your password alone now signs you in.\n\nIf this was not you, reset your password and contact your administrator immediately.");
    return { ok: true };
  });

  app.post("/recovery-codes", limit, async (req) => {
    const a = requireAuth(req);
    const body = z.object({ password: z.string().min(1).max(256), code: z.string().trim().min(1).max(40) }).parse(req.body);
    const out = await db.tx(dbContext(a), async (c) => {
      const u = await checkPassword(c, a, body.password);
      if (!u.totp_enabled) throw badRequest("Two-factor sign-in is not on.", "mfa_not_enabled");
      await checkSecondFactor(c, u, body.code);
      const codes = await storeRecoveryCodes(c, a);
      await audit(c, { ...meta(req, a), action: "auth.2fa_recovery_codes_regenerated", targetType: "user", targetId: a.userId });
      return { codes, name: u.full_name as string };
    });
    await sendSecurityEmail(mailer, a.email, out.name, "new recovery codes",
      "New recovery codes were created for your Lensmon AI account. Your old recovery codes no longer work.");
    return { recoveryCodes: out.codes };
  });
}

/** Admin reset (lost phone): clears the user's 2FA and signs them out everywhere. Caller checks permission and scope. */
export async function resetUserMfa(c: pg.PoolClient, userId: string) {
  const r = await c.query(
    `UPDATE tenant_users SET totp_enabled = false, totp_secret_enc = NULL, totp_pending_enc = NULL, totp_enabled_at = NULL,
       totp_last_step = NULL WHERE id = $1 AND deleted_at IS NULL RETURNING id, email, full_name, tenant_id, role`, [userId]);
  if (!r.rowCount) return null;
  await c.query("DELETE FROM mfa_recovery_codes WHERE user_id = $1", [userId]);
  await c.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
  await forgetDevices(c, userId);
  return r.rows[0] as { id: string; email: string; full_name: string; tenant_id: string | null; role: string };
}
