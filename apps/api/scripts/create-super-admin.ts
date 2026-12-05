/**
 * Creates (or resets the password of) the platform Super Admin.
 *
 *   pnpm --filter @lensmon/api create-super-admin
 *
 * Reads SUPER_ADMIN_EMAIL / SUPER_ADMIN_NAME / SUPER_ADMIN_PASSWORD from the environment, or asks
 * interactively. Nothing is hard-coded: there is no default admin account or password.
 */
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { createDb, SYSTEM_CONTEXT } from "../src/db.js";
import { hashPassword, passwordProblem } from "../src/security/passwords.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const rl = createInterface({ input: stdin, output: stdout });
const email = (process.env.SUPER_ADMIN_EMAIL || (await rl.question("Super Admin email: "))).trim().toLowerCase();
const name = (process.env.SUPER_ADMIN_NAME || (await rl.question("Full name: "))).trim() || "Platform Owner";
const password = process.env.SUPER_ADMIN_PASSWORD || (await rl.question("Password (min 10 chars, mixed): "));
rl.close();

const problem = passwordProblem(password, email);
if (problem) {
  console.error(problem);
  process.exit(1);
}
const db = createDb(url);
const hash = await hashPassword(password);
const r = await db.tx(SYSTEM_CONTEXT, async (c) => {
  const existing = (await c.query("SELECT id, role FROM tenant_users WHERE email = $1 AND deleted_at IS NULL", [email])).rows[0];
  if (existing && existing.role !== "super_admin") throw new Error("That email belongs to a client user.");
  const row = existing
    ? (await c.query("UPDATE tenant_users SET password_hash = $2, status = 'active', full_name = $3, failed_login_count = 0, locked_until = NULL, password_changed_at = now() WHERE id = $1 RETURNING id", [existing.id, hash, name])).rows[0]
    : (await c.query("INSERT INTO tenant_users (tenant_id, role, email, full_name, password_hash, status, password_changed_at) VALUES (NULL, 'super_admin', $1, $2, $3, 'active', now()) RETURNING id", [email, name, hash])).rows[0];
  await c.query("INSERT INTO audit_logs (actor_user_id, actor_role, action, target_type, target_id) VALUES ($1::uuid, 'super_admin', $2, 'user', $1::text)",
    [row.id, existing ? "platform.super_admin_password_reset_cli" : "platform.super_admin_created_cli"]);
  return { id: row.id, created: !existing };
});
console.log(r.created ? `Super Admin created: ${email}` : `Super Admin password reset: ${email}`);
await db.close();
