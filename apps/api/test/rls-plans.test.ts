/**
 * Phase 8 load-test finding: row-level security must stay index-friendly.
 * A policy of the form "app_is_platform_admin() OR tenant_id = …" forces a full table scan on every
 * tenant query. Tenant policies use the range form (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi()).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "../src/db.js";
import { createTenant } from "./helpers.js";
import { TEST_DATABASE_URL } from "./env.js";

let db: Db;
let tenantId: string;
beforeAll(async () => {
  db = createDb(TEST_DATABASE_URL);
  tenantId = (await createTenant(db, "Plans")).id;
  await createTenant(db, "Plans2");
});
afterAll(async () => { await db.close(); });

describe("RLS policies use indexes", () => {
  it("every policy that filters reads of tenant data uses the range form", async () => {
    const { rows } = await db.pool.query(`
      SELECT p.tablename, p.policyname, p.qual FROM pg_policies p
      WHERE p.schemaname = 'public' AND p.permissive = 'PERMISSIVE' AND p.cmd IN ('ALL', 'SELECT')
        AND (p.tablename = 'tenants' OR EXISTS (SELECT 1 FROM information_schema.columns c
              WHERE c.table_schema = 'public' AND c.table_name = p.tablename AND c.column_name = 'tenant_id'))`);
    expect(rows.length).toBeGreaterThan(25);
    // Platform-only policies (no tenant arm, so no OR) are fine as they are.
    const bad = rows.filter((r) => !String(r.qual).includes("app_tenant_lo()") && r.qual !== "app_is_platform_admin()");
    expect(bad, JSON.stringify(bad)).toEqual([]);
  });

  it("a tenant query on alerts and daily stats is an index range on tenant_id, not a filtered scan", async () => {
    for (const sql of [
      "SELECT count(*) FROM alerts WHERE first_seen_at > now() - interval '365 days'",
      "SELECT sum(health_checks) FROM camera_daily_stats WHERE day > current_date - 365",
    ]) {
      const plan = await db.tx({ tenantId, userId: null, isPlatformAdmin: false }, async (c) => {
        await c.query("SET LOCAL enable_seqscan = off");
        return JSON.stringify((await c.query(`EXPLAIN (FORMAT JSON) ${sql}`)).rows[0]);
      });
      expect(plan, sql).toMatch(/"Index Cond":"[^"]*tenant_id >= /);
    }
  });

  it("the three contexts still see what they should", async () => {
    const count = (ctx: { tenantId: string | null; isPlatformAdmin: boolean }) =>
      db.tx({ ...ctx, userId: null }, async (c) => (await c.query("SELECT count(*)::int AS n, count(DISTINCT tenant_id)::int AS t, count(*) FILTER (WHERE tenant_id IS NULL)::int AS platform_rows FROM tenant_users")).rows[0]);
    expect(await count({ tenantId: null, isPlatformAdmin: false })).toEqual({ n: 0, t: 0, platform_rows: 0 });
    const own = await count({ tenantId, isPlatformAdmin: false });
    expect(own).toMatchObject({ t: 1, platform_rows: 0 });
    expect(own.n).toBeGreaterThan(0);
    const all = await count({ tenantId: null, isPlatformAdmin: true });
    expect(all.t).toBeGreaterThan(1);
  });
});
