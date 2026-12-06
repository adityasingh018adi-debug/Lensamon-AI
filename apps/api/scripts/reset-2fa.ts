/**
 * Turns off two-factor sign-in for one account and signs it out everywhere: the recovery path for a
 * Super Admin who lost their phone and their recovery codes (client users are reset by their
 * Client Admin or by a Super Admin in the app). Needs server access, so it is not reachable from the web.
 *
 *   pnpm --filter @lensmon/api reset-2fa someone@example.com
 *
 * The user must set 2FA up again at the next sign-in if policy requires it.
 */
import { createDb, SYSTEM_CONTEXT } from "../src/db.js";
import { resetUserMfa } from "../src/routes/mfa.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const email = (process.argv[2] ?? "").trim().toLowerCase();
if (!email.includes("@")) {
  console.error("Usage: reset-2fa <email>");
  process.exit(1);
}
const db = createDb(url);
const done = await db.tx(SYSTEM_CONTEXT, async (c) => {
  const u = (await c.query("SELECT id FROM tenant_users WHERE email = $1 AND deleted_at IS NULL", [email])).rows[0];
  if (!u) return null;
  const r = await resetUserMfa(c, u.id);
  await c.query(
    "INSERT INTO audit_logs (tenant_id, actor_user_id, actor_role, action, target_type, target_id) VALUES ($1, NULL, 'cli', 'platform.user_2fa_reset_cli', 'user', $2)",
    [r!.tenant_id, u.id]);
  return r;
});
console.log(done ? `Two-factor sign-in reset for ${email}. All sessions were signed out.` : `No active account for ${email}.`);
await db.close();
