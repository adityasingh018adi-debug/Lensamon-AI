/**
 * Creates (or resets the password of) the platform Super Admin.
 *
 *   pnpm --filter @lensmon/api create-super-admin
 *
 * Reads SUPER_ADMIN_EMAIL / SUPER_ADMIN_NAME / SUPER_ADMIN_PASSWORD from the environment, or asks
 * interactively. Nothing is hard-coded: there is no default admin account or password.
 * There is one Super Admin. Add --replace to hand over to another email; the old account is switched off.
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
rl.close();

/** Reads a line from the terminal without showing what is typed. */
function hiddenQuestion(prompt: string): Promise<string> {
  if (!stdin.isTTY) throw new Error("No terminal to type the password in: set SUPER_ADMIN_PASSWORD instead.");
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") { done(); resolve(value); return; }
        if (ch === "\u0003") { done(); reject(new Error("Cancelled")); return; }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else if (ch >= " ") value += ch;
      }
    };
    const done = () => { stdin.off("data", onData); stdin.setRawMode(false); stdin.pause(); stdout.write("\n"); };
    stdin.on("data", onData);
  });
}

let password = process.env.SUPER_ADMIN_PASSWORD ?? "";
if (!password) {
  password = await hiddenQuestion("Password (min 10 chars, mixed; not shown): ");
  if ((await hiddenQuestion("Type it again: ")) !== password) {
    console.error("The two passwords do not match.");
    process.exit(1);
  }
}

const problem = passwordProblem(password, email);
if (problem) {
  console.error(problem);
  process.exit(1);
}
const db = createDb(url);
const hash = await hashPassword(password);
const replace = process.argv.includes("--replace");
try {
  const r = await db.tx(SYSTEM_CONTEXT, async (c) => {
    const existing = (await c.query("SELECT id, role FROM tenant_users WHERE email = $1 AND deleted_at IS NULL", [email])).rows[0];
    if (existing && existing.role !== "super_admin") throw new Error("That email belongs to a client user.");
    const owner = (await c.query("SELECT o.user_id AS id, u.email FROM platform_owner o JOIN tenant_users u ON u.id = o.user_id FOR UPDATE OF o")).rows[0];
    if (owner && owner.id !== existing?.id && !replace) {
      throw new Error("There is already one Super Admin, and only one is allowed. To hand over to this email, run the command again with --replace: the old account is then switched off.");
    }
    const row = existing
      ? (await c.query("UPDATE tenant_users SET password_hash = $2, status = 'active', full_name = $3, failed_login_count = 0, locked_until = NULL, password_changed_at = now() WHERE id = $1 RETURNING id", [existing.id, hash, name])).rows[0]
      : (await c.query("INSERT INTO tenant_users (tenant_id, role, email, full_name, password_hash, status, password_changed_at) VALUES (NULL, 'super_admin', $1, $2, $3, 'active', now()) RETURNING id", [email, name, hash])).rows[0];
    await c.query("INSERT INTO platform_owner (user_id) VALUES ($1) ON CONFLICT (only_one) DO UPDATE SET user_id = $1, set_at = now()", [row.id]);
    // Whoever held this account, or any other Super Admin account when handing over, is signed out at once.
    if (replace) await c.query("UPDATE tenant_users SET status = 'disabled' WHERE role = 'super_admin' AND id <> $1 AND deleted_at IS NULL", [row.id]);
    await c.query("UPDATE user_sessions SET revoked_at = now() WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM tenant_users WHERE id = $1 OR (role = 'super_admin' AND status = 'disabled'))", [row.id]);
    await c.query("INSERT INTO audit_logs (actor_user_id, actor_role, action, target_type, target_id) VALUES ($1::uuid, 'super_admin', $2, 'user', $1::text)",
      [row.id, existing ? "platform.super_admin_password_reset_cli" : "platform.super_admin_created_cli"]);
    return { created: !existing, replaced: replace && !!owner && owner.id !== row.id };
  });
  console.log((r.created ? `Super Admin created: ${email}` : `Super Admin password reset: ${email}. Every device was signed out.`) + (r.replaced ? " The old Super Admin account is switched off." : ""));
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.close();
}
