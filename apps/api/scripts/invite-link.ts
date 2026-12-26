/**
 * Prints a fresh invitation link for a user who has not accepted their invitation yet: the way in
 * when email cannot be delivered (for example while a domain's DNS is still changing). Needs server
 * access, so it is not reachable from the web. Earlier unused links for that user stop working.
 *
 *   node dist/scripts/invite-link.js someone@example.com
 *
 * The link is a password-setting key valid for 7 days: open it yourself, do not paste it anywhere.
 */
import { createDb, SYSTEM_CONTEXT } from "../src/db.js";
import { inviteLink, issueUserToken } from "../src/lib/users.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const origin = process.env.APP_ORIGIN;
if (!origin) throw new Error("APP_ORIGIN is not set");
const email = (process.argv[2] ?? "").trim().toLowerCase();
if (!email.includes("@")) {
  console.error("Usage: invite-link <email>");
  process.exit(1);
}
const db = createDb(url);
const out = await db.tx(SYSTEM_CONTEXT, async (c) => {
  const u = (await c.query("SELECT id, tenant_id, status FROM tenant_users WHERE email = $1 AND deleted_at IS NULL", [email])).rows[0];
  if (!u) return { error: `No account for ${email}.` };
  if (u.status !== "invited") return { error: `${email} has already accepted the invitation: use "Forgot password" on the sign-in page.` };
  const token = await issueUserToken(c, { id: u.id, tenantId: u.tenant_id }, "invite");
  await c.query(
    "INSERT INTO audit_logs (tenant_id, actor_user_id, actor_role, action, target_type, target_id) VALUES ($1, NULL, 'cli', 'platform.invite_link_cli', 'user', $2)",
    [u.tenant_id, u.id]);
  return { link: inviteLink(origin, token) };
});
await db.close();
if ("error" in out) { console.error(out.error); process.exit(1); }
console.log(`Invitation link for ${email} (valid 7 days, opens once):\n${out.link}`);
