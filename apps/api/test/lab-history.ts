/**
 * LAB / DEMO ONLY. Adds 30 days of synthetic history (health checks, AI events, alerts) to the
 * "[DEMO] Sunrise Retail" demo company so the report pages have something to draw in screenshots.
 * Every camera and alert it creates says "demo history" in its name or title. It refuses to run
 * unless DEMO_MODE=true, outside production, and only touches a tenant whose name starts "[DEMO]".
 *
 *   DEMO_MODE=true tsx --env-file=../../.env test/lab-history.ts
 */
import { createDb, SYSTEM_CONTEXT } from "../src/db.js";
import { backfillMissing, runRollup } from "../src/workers/rollup.js";

if (process.env.DEMO_MODE !== "true" || process.env.NODE_ENV === "production") {
  console.error("Refusing: lab history is for DEMO_MODE=true outside production only.");
  process.exit(1);
}
const db = createDb(process.env.DATABASE_URL!);
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

const DAYS = 30;
await db.tx(SYSTEM_CONTEXT, async (c) => {
  const t = (await c.query("SELECT id FROM tenants WHERE slug = 'demo-sunrise-retail' AND name LIKE '[DEMO]%'")).rows[0];
  if (!t) throw new Error("Demo tenant not found; run the demo seed first.");
  const existing = (await c.query("SELECT count(*)::int AS n FROM cameras WHERE tenant_id = $1 AND name LIKE '%(demo history)'", [t.id])).rows[0].n;
  if (existing) { console.log("Demo history already present."); return; }
  const branches = (await c.query("SELECT id, name FROM branches WHERE tenant_id = $1 ORDER BY name", [t.id])).rows;
  const specs = [
    { name: "Entrance (demo history)", branch: branches.find((b) => b.name.includes("Koregaon")) ?? branches[0], flaky: 0.02, outageEvery: 6 },
    { name: "Billing counter (demo history)", branch: branches.find((b) => b.name.includes("Koregaon")) ?? branches[0], flaky: 0.005, outageEvery: 0 },
    { name: "Loading bay (demo history)", branch: branches.find((b) => b.name.includes("Hinjewadi")) ?? branches[1], flaky: 0.06, outageEvery: 3 },
  ];
  const now = Date.now();
  for (const s of specs) {
    const cam = (await c.query(
      `INSERT INTO cameras (tenant_id, branch_id, name, protocol, status, ai_enabled, last_connected_at, location)
       VALUES ($1, $2, $3, 'rtsp', 'online', true, now(), 'Synthetic demo data') RETURNING id`, [t.id, s.branch.id, s.name])).rows[0].id;
    const rows: unknown[][] = [];
    for (let m = DAYS * 24 * 4; m >= 0; m--) {
      const ts = new Date(now - m * 15 * 60_000);
      const day = Math.floor(m / 96);
      const hour = ts.getUTCHours();
      const outage = s.outageEvery && day % s.outageEvery === 1 && hour >= 20 && hour < 22;
      const status = outage ? "offline" : rand() < s.flaky ? "unstable" : "online";
      rows.push([t.id, cam, ts, status]);
    }
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      await c.query(`INSERT INTO camera_health (tenant_id, camera_id, checked_at, status) SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::timestamptz[], $4::text[])`,
        [chunk.map((r) => r[0]), chunk.map((r) => r[1]), chunk.map((r) => r[2]), chunk.map((r) => r[3])]);
    }
    for (let d = DAYS; d >= 0; d--) {
      const n = Math.floor(rand() * (s.name.startsWith("Entrance") ? 6 : 3));
      for (let k = 0; k < n; k++) {
        const ts = new Date(now - d * 86400_000 - Math.floor(rand() * 12) * 3600_000);
        if (ts.getTime() > now) continue;
        const prio = rand() < 0.1 ? "critical" : rand() < 0.3 ? "high" : rand() < 0.6 ? "medium" : "low";
        const type = rand() < 0.7 ? "person" : "vehicle";
        const ack = rand() < 0.8 ? new Date(ts.getTime() + (2 + Math.floor(rand() * 20)) * 60_000) : null;
        const verification = ack ? (rand() < 0.2 ? "false_positive" : "confirmed") : "unverified";
        const alert = (await c.query(
          `INSERT INTO alerts (tenant_id, camera_id, branch_id, detection_type, priority, status, verification, title, first_seen_at, last_seen_at, dedup_key, acknowledged_at, event_count)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, gen_random_uuid()::text, $10, $11) RETURNING id`,
          [t.id, cam, s.branch.id, type, prio, ack ? "resolved" : "notified", verification,
           `${type === "person" ? "Person" : "Vehicle"} detected (demo history)`, ts, ack, 1 + Math.floor(rand() * 4)])).rows[0].id;
        await c.query(`INSERT INTO ai_events (tenant_id, camera_id, alert_id, detection_type, label, confidence, frame_ts, message)
                       VALUES ($1, $2, $3, $4, $4, $5, $6, 'Synthetic demo event')`, [t.id, cam, alert, type, 0.6 + rand() * 0.35, ts]);
      }
    }
  }
  console.log("Demo history added for", specs.length, "cameras.");
});
const t = (await db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT id FROM tenants WHERE slug = 'demo-sunrise-retail'"))).rows[0];
console.log("rollup rows", await backfillMissing(db, 29, new Date(), t.id));
await runRollup(db, new Date(), t.id);
await db.close();
