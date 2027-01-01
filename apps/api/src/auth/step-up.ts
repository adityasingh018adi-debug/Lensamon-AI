/**
 * A fresh authenticator code for one sensitive action (header "x-otp"), even though the person is signed in.
 * So a stolen session or an unlocked computer cannot create a client or take one over.
 */
import type { FastifyRequest } from "fastify";
import type { Deps } from "../app.js";
import { audit } from "../lib/audit.js";
import { HttpError, forbidden } from "../lib/errors.js";
import { openTotpSecret, verifyTotp } from "../security/totp.js";
import { dbContext, type Auth } from "./context.js";

export async function requireFreshCode(deps: Pick<Deps, "db" | "vault" | "settings">, req: FastifyRequest, a: Auth, action: string): Promise<void> {
  if (!a.totpEnabled) throw forbidden("Turn on two-factor sign-in first (Platform settings). This action needs a code from your phone.", "otp_setup_required");
  const code = req.headers["x-otp"];
  if (typeof code !== "string" || !code) throw forbidden("Enter the 6-digit code from your authenticator app to continue.", "otp_required");
  const s = await deps.settings.get();
  const result = await deps.db.tx(dbContext(a), async (c) => {
    const u = (await c.query("SELECT totp_secret_enc, totp_last_step, locked_until FROM tenant_users WHERE id = $1 FOR UPDATE", [a.userId])).rows[0];
    if (u.locked_until && new Date(u.locked_until) > new Date()) return "locked";
    const step = verifyTotp(openTotpSecret(deps.vault, a.userId, u.totp_secret_enc), code.slice(0, 20), u.totp_last_step === null ? null : Number(u.totp_last_step));
    if (step !== null) {
      await c.query("UPDATE tenant_users SET totp_last_step = $2, failed_login_count = 0 WHERE id = $1", [a.userId, step]);
      return "ok";
    }
    // Wrong codes count towards the same lock as wrong passwords.
    await c.query(
      `UPDATE tenant_users SET failed_login_count = failed_login_count + 1,
         locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
       WHERE id = $1`, [a.userId, s["security.max_failed_logins"], s["security.lockout_minutes"]]);
    await audit(c, { tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, action: "auth.action_code_failed",
      ip: req.ip, userAgent: req.headers["user-agent"] ?? null, metadata: { action } });
    await c.query("INSERT INTO login_attempts (email, ip, success, reason) VALUES ($1, $2, false, 'bad_action_code')", [a.email, req.ip]);
    return "wrong";
  });
  if (result === "locked") throw new HttpError(429, "account_locked", "Too many wrong codes. Wait a while, then try again.");
  if (result === "wrong") throw forbidden("That code is not correct or was already used. Wait for the next code in your app and type that one.", "otp_invalid");
}
