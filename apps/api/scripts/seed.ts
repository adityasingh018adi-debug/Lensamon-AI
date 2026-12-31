/**
 * DEMO MODE seed. Creates two clearly-labelled demo client companies with branches and users so the
 * product can be explored locally. It creates NO cameras, NO AI events and NO payments: those
 * must come from real integrations, and the dashboards show them as empty until then.
 *
 * Refuses to run unless DEMO_MODE=true and NODE_ENV is not production.
 */
import { createDb, SYSTEM_CONTEXT } from "../src/db.js";
import { hashPassword } from "../src/security/passwords.js";
import { assignSubscription } from "../src/lib/subscriptions.js";

if (process.env.DEMO_MODE !== "true" || process.env.NODE_ENV === "production") {
  console.error("Refusing to seed: set DEMO_MODE=true (never in production).");
  process.exit(1);
}
const password = process.env.DEMO_PASSWORD;
if (!password || password.length < 10) {
  console.error("Set DEMO_PASSWORD (min 10 chars) for the demo users.");
  process.exit(1);
}
const db = createDb(process.env.DATABASE_URL!);
const hash = await hashPassword(password);

const demos = [
  { name: "[DEMO] Sunrise Retail Pvt Ltd", slug: "demo-sunrise-retail", city: "Pune", plan: "growth", mode: "active" as const,
    branches: ["Koregaon Park Store", "Hinjewadi Store", "Central Warehouse"],
    users: [["admin@sunrise.demo", "Priya Sharma (demo)", "client_admin"], ["viewer@sunrise.demo", "Rahul Mehta (demo)", "client_viewer"]] },
  { name: "[DEMO] Northstar Logistics", slug: "demo-northstar-logistics", city: "Gurugram", plan: "starter", mode: "trial" as const,
    branches: ["Gurugram Hub"],
    users: [["admin@northstar.demo", "Arjun Verma (demo)", "client_admin"]] },
];

await db.tx(SYSTEM_CONTEXT, async (c) => {
  for (const d of demos) {
    const exists = await c.query("SELECT id FROM tenants WHERE slug = $1", [d.slug]);
    if (exists.rowCount) { console.log(`exists: ${d.name}`); continue; }
    const t = (await c.query(
      "INSERT INTO tenants (name, slug, city, state, contact_email, notes) VALUES ($1, $2, $3, 'Demo', $4, 'Demo-mode seed data') RETURNING id",
      [d.name, d.slug, d.city, d.users[0]![0]])).rows[0];
    for (const b of d.branches) await c.query("INSERT INTO branches (tenant_id, name, city) VALUES ($1, $2, $3)", [t.id, b, d.city]);
    for (const [email, name, role] of d.users) {
      await c.query("INSERT INTO tenant_users (tenant_id, role, email, full_name, password_hash, status, is_owner) VALUES ($1, $2, $3, $4, $5, 'active', $6)",
        [t.id, role, email, name, hash, email === d.users.find((u) => u[2] === "client_admin")?.[0]]);
    }
    await assignSubscription(c, t.id, { planCode: d.plan, billingCycle: "monthly", mode: d.mode, notes: "demo" }, null, 14);
    console.log(`created: ${d.name}`);
  }
});
await db.close();
console.log("Demo users: admin@sunrise.demo, viewer@sunrise.demo, admin@northstar.demo (password from DEMO_PASSWORD)");
