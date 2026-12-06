/**
 * Phase 6 reports: rollups, summaries, history, exports, and that every report respects the
 * tenant boundary and a Viewer's camera grants.
 */
import { inflateSync } from "node:zlib";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { backfillDays, backfillMissing, istDay, runRollup } from "../src/workers/rollup.js";
import { parseRange } from "../src/routes/reports.js";
import { toCsv } from "../src/reports/export.js";
import { Agent, createSuperAdmin, createTenant, makeApp, type TestCtx } from "./helpers.js";

let ctx: TestCtx;
let A: Awaited<ReturnType<typeof createTenant>>, B: Awaited<ReturnType<typeof createTenant>>;
let adminA: Agent, viewerA: Agent, adminB: Agent, owner: Agent, anon: Agent;
let branch2: string, camA1: string, camA2: string, camA3: string, camB1: string;
const now = new Date();
const D = istDay(now, -3);                       // the test day (India time)
const at = (hhmm: string) => new Date(`${D}T${hhmm}:00+05:30`);
const q = (extra = "") => `from=${istDay(now, -6)}&to=${istDay(now)}${extra}`;

/** Text drawn in a pdfkit PDF (standard fonts write hex strings inside TJ arrays). */
function pdfText(buf: Buffer): string {
  let out = "";
  const raw = buf.toString("latin1");
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let s: string;
    try { s = inflateSync(Buffer.from(m[1]!, "latin1")).toString("latin1"); } catch { continue; }
    for (const arr of s.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      out += [...arr[1]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1]!, "hex").toString("latin1")).join("") + "\n";
    }
  }
  return out;
}

beforeAll(async () => {
  ctx = await makeApp();
  A = await createTenant(ctx.db, "RepA");
  B = await createTenant(ctx.db, "RepB");
  const ownerEmail = await createSuperAdmin(ctx.db);
  await ctx.db.tx(SYSTEM_CONTEXT, async (c) => {
    branch2 = (await c.query("INSERT INTO branches (tenant_id, name) VALUES ($1, 'RepA Warehouse') RETURNING id", [A.id])).rows[0].id;
    const cam = async (t: string, b: string, name: string) =>
      (await c.query("INSERT INTO cameras (tenant_id, branch_id, name, protocol, status) VALUES ($1, $2, $3, 'rtsp', 'online') RETURNING id", [t, b, name])).rows[0].id as string;
    camA1 = await cam(A.id, A.branchId, "Front Gate A1");
    camA2 = await cam(A.id, A.branchId, "Lobby A2");
    camA3 = await cam(A.id, branch2, "Dock A3");
    camB1 = await cam(B.id, B.branchId, "Bravo Cam B1");
    await c.query("INSERT INTO user_camera_grants (tenant_id, user_id, camera_id) VALUES ($1, $2, $3)", [A.id, A.viewerId, camA1]);

    const check = (t: string, camId: string, ts: Date, status: string) =>
      c.query("INSERT INTO camera_health (tenant_id, camera_id, checked_at, status) VALUES ($1, $2, $3, $4)", [t, camId, ts, status]);
    // A1: 8 online then 2 offline -> 80% and one outage. A2: 4 online. A3: 4 offline (no outage: never online).
    for (let i = 0; i < 10; i++) await check(A.id, camA1, at(`1${i}:00`), i < 8 ? "online" : "offline");
    for (let i = 0; i < 4; i++) await check(A.id, camA2, at(`0${i + 1}:30`), "online");
    for (let i = 0; i < 4; i++) await check(A.id, camA3, at(`0${i + 1}:45`), "offline");
    for (let i = 0; i < 2; i++) await check(B.id, camB1, at(`0${i + 1}:15`), "online");
    for (let i = 0; i < 3; i++) {
      await c.query("INSERT INTO ai_events (tenant_id, camera_id, detection_type, confidence, frame_ts) VALUES ($1, $2, 'person', 0.9, $3)", [A.id, camA1, at(`11:0${i}`)]);
    }
    const alert = (t: string, camId: string, b: string, prio: string, title: string, hhmm: string) =>
      c.query(`INSERT INTO alerts (tenant_id, camera_id, branch_id, detection_type, priority, title, first_seen_at, last_seen_at, dedup_key, status, acknowledged_at)
               VALUES ($1, $2, $3, 'person', $4, $5, $6, $6, gen_random_uuid()::text, 'acknowledged', $6::timestamptz + interval '4 minutes')`,
        [t, camId, b, prio, title, at(hhmm)]);
    await alert(A.id, camA1, A.branchId, "critical", "Person at front gate", "12:00");
    await alert(A.id, camA1, A.branchId, "low", "=cmd|'/c calc'!A1", "12:30");
    await alert(A.id, camA3, branch2, "high", "Person at dock", "13:00");
    for (let i = 0; i < 5; i++) await alert(B.id, camB1, B.branchId, "medium", `Bravo alert ${i}`, `0${i + 1}:00`);
  });
  await backfillMissing(ctx.db, 5, now, A.id);
  await backfillMissing(ctx.db, 5, now, B.id);
  adminA = await new Agent(ctx.app).login(A.adminEmail);
  viewerA = await new Agent(ctx.app).login(A.viewerEmail);
  adminB = await new Agent(ctx.app).login(B.adminEmail);
  owner = await new Agent(ctx.app).login(ownerEmail);
  anon = new Agent(ctx.app);
});

afterAll(async () => { await ctx.app.close(); await ctx.db.close(); });

describe("rollup", () => {
  it("writes per-camera daily stats with uptime checks, outages and AI events", async () => {
    const rows = (await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query(
      "SELECT camera_id, health_checks, online_checks, offline_checks, outages, ai_events FROM camera_daily_stats WHERE tenant_id = $1 AND day = $2 ORDER BY health_checks DESC", [A.id, D]))).rows;
    const a1 = rows.find((r) => r.camera_id === camA1);
    expect(a1).toMatchObject({ health_checks: 10, online_checks: 8, offline_checks: 2, outages: 1, ai_events: 3 });
    expect(rows.find((r) => r.camera_id === camA3)).toMatchObject({ health_checks: 4, online_checks: 0, outages: 0 });
    const usage = (await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT metric, quantity FROM usage_records WHERE tenant_id = $1 AND day = $2", [A.id, D]))).rows;
    expect(Object.fromEntries(usage.map((u) => [u.metric, u.quantity]))).toMatchObject({ cameras_connected: 2, ai_events: 3 });
  });

  it("backfill never overwrites a finished day; the live run updates today", async () => {
    await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE camera_daily_stats SET online_checks = 7 WHERE camera_id = $1 AND day = $2", [camA1, D]));
    // The raw data for D is still there, but a past day must not be recomputed.
    await backfillMissing(ctx.db, 5, now, A.id);
    let r = (await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT online_checks FROM camera_daily_stats WHERE camera_id = $1 AND day = $2", [camA1, D]))).rows[0];
    expect(r.online_checks).toBe(7);
    await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE camera_daily_stats SET online_checks = 8 WHERE camera_id = $1 AND day = $2", [camA1, D]));

    await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query("INSERT INTO camera_health (tenant_id, camera_id, checked_at, status) VALUES ($1, $2, now() - interval '1 minute', 'online')", [B.id, camB1]));
    await runRollup(ctx.db, new Date(), B.id);
    r = (await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT health_checks FROM camera_daily_stats WHERE camera_id = $1 AND day = $2", [camB1, istDay(new Date())]))).rows[0];
    expect(r.health_checks).toBeGreaterThanOrEqual(1);
  });

  it("backfill window stays inside raw retention", () => {
    expect(backfillDays(90)).toBe(28);
    expect(backfillDays(7)).toBe(5);
    expect(backfillDays(1)).toBe(0);
  });

  it("clients cannot write rollup tables (RLS)", async () => {
    const tctx = { tenantId: A.id, userId: A.adminId, isPlatformAdmin: false };
    await expect(ctx.db.tx(tctx, (c) => c.query("INSERT INTO usage_records (tenant_id, day, metric, quantity) VALUES ($1, current_date, 'ai_events', 999)", [A.id]))).rejects.toThrow(/row-level security/);
    await expect(ctx.db.tx(tctx, (c) => c.query("UPDATE camera_daily_stats SET ai_events = 999 WHERE camera_id = $1", [camA1]))).resolves.toMatchObject({ rowCount: 0 });
    await expect(ctx.db.tx(tctx, (c) => c.query("INSERT INTO camera_daily_stats (tenant_id, camera_id, day) VALUES ($1, $2, current_date - 100)", [A.id, camA1]))).rejects.toThrow(/row-level security/);
    // The AI ingest's own metric is still writable in tenant context.
    await expect(ctx.db.tx(tctx, (c) => c.query("INSERT INTO usage_records (tenant_id, day, metric, quantity) VALUES ($1, current_date - 200, 'ai_frames', 1)", [A.id]))).resolves.toBeTruthy();
  });
});

describe("summary and permissions", () => {
  it("admin sees the whole tenant, with usage", async () => {
    const r = await adminA.get(`/api/tenant/reports/summary?${q()}`);
    expect(r.statusCode).toBe(200);
    const s = r.json();
    expect(s.totals).toMatchObject({ alerts: 3, critical: 1, high: 1, low: 1, acknowledged: 3, outages: 1, ai_events: 3, cameras: 3 });
    expect(s.totals.median_ack_minutes).toBe(4);
    expect(s.totals.uptime_pct).toBeCloseTo(66.67, 1);          // 12 online of 18 checks
    expect(s.daily.find((d: { day: string }) => d.day === D)).toMatchObject({ alerts: 3, critical: 1, ai_events: 3, outages: 1 });
    expect(s.byBranch.map((b: { name: string }) => b.name).sort()).toEqual(["RepA HQ", "RepA Warehouse"].sort());
    expect(s.usage).not.toBeNull();
    expect(s.scope).toBe("All branches and cameras");
  });

  it("viewer sees only granted cameras and no usage", async () => {
    const s = (await viewerA.get(`/api/tenant/reports/summary?${q()}`)).json();
    expect(s.totals).toMatchObject({ alerts: 2, critical: 1, cameras: 1 });
    expect(s.totals.uptime_pct).toBe(80);
    expect(s.cameras.map((c: { name: string }) => c.name)).toEqual(["Front Gate A1"]);
    expect(s.byBranch.map((b: { name: string }) => b.name)).toEqual(["RepA HQ"]);
    expect(s.usage).toBeNull();
    const f = (await viewerA.get("/api/tenant/reports/filters")).json();
    expect(f.cameras.map((c: { id: string }) => c.id)).toEqual([camA1]);
    expect(f.branches.map((b: { id: string }) => b.id)).toEqual([A.branchId]);
  });

  it("a branch or camera outside the caller's scope is 404, not an empty report", async () => {
    expect((await viewerA.get(`/api/tenant/reports/summary?${q(`&cameraId=${camA3}`)}`)).statusCode).toBe(404);
    expect((await viewerA.get(`/api/tenant/reports/summary?${q(`&branchId=${branch2}`)}`)).statusCode).toBe(404);
    expect((await viewerA.get(`/api/tenant/reports/cameras/${camA3}/timeline?${q()}`)).statusCode).toBe(404);
    expect((await viewerA.get(`/api/tenant/reports/export?dataset=alerts&format=csv&${q(`&cameraId=${camA3}`)}`)).statusCode).toBe(404);
    expect((await adminB.get(`/api/tenant/reports/summary?${q(`&cameraId=${camA1}`)}`)).statusCode).toBe(404);
    expect((await adminB.get(`/api/tenant/reports/summary?${q(`&branchId=${A.branchId}`)}`)).statusCode).toBe(404);
    expect((await adminB.get(`/api/tenant/reports/cameras/${camA1}/timeline?${q()}`)).statusCode).toBe(404);
  });

  it("another tenant's data never appears", async () => {
    const s = (await adminB.get(`/api/tenant/reports/summary?${q()}`)).json();
    expect(s.totals).toMatchObject({ alerts: 5, cameras: 1 });
    expect(JSON.stringify(s)).not.toContain("Front Gate");
  });

  it("filters by branch and camera", async () => {
    expect((await adminA.get(`/api/tenant/reports/summary?${q(`&branchId=${branch2}`)}`)).json().totals.alerts).toBe(1);
    const s = (await adminA.get(`/api/tenant/reports/summary?${q(`&cameraId=${camA1}`)}`)).json();
    expect(s.totals.alerts).toBe(2);
    expect(s.scope).toBe("Camera: Front Gate A1");
  });

  it("camera timeline lists status episodes", async () => {
    const r = (await adminA.get(`/api/tenant/reports/cameras/${camA1}/timeline?${q()}`)).json();
    expect(r.camera.name).toBe("Front Gate A1");
    expect(r.camera).not.toHaveProperty("rtsp_path");
    expect(r.camera).not.toHaveProperty("host");
    const states = r.episodes.map((e: { status: string }) => e.status);
    expect(states.slice(-2)).toEqual(["offline", "online"]);       // newest first
  });

  it("only signed-in tenant users with reports.view may read reports", async () => {
    expect((await anon.get(`/api/tenant/reports/summary?${q()}`)).statusCode).toBe(401);
    expect((await owner.get(`/api/tenant/reports/summary?${q()}`)).statusCode).toBe(403);
    expect((await adminA.get(`/api/platform/reports/summary?${q()}`)).statusCode).toBe(403);
  });

  it("validates the period", async () => {
    expect((await adminA.get("/api/tenant/reports/summary?from=2026-03-10&to=2026-03-01")).json().error.message).toMatch(/on or before/);
    expect((await adminA.get("/api/tenant/reports/summary?from=2024-01-01&to=2026-01-01")).json().error.message).toMatch(/at most 366/);
    expect((await adminA.get("/api/tenant/reports/summary?from=2026-02-30&to=2026-03-01")).statusCode).toBe(400);
    expect((await adminA.get(`/api/tenant/reports/summary?to=${istDay(now, 5)}`)).statusCode).toBe(400);
    expect(parseRange({}, new Date("2026-06-15T12:00:00Z"))).toEqual({ from: "2026-05-17", to: "2026-06-15", days: 30 });
  });
});

describe("exports", () => {
  it("CSV alert log: BOM, header, rows, formula cells neutralised", async () => {
    const r = await adminA.get(`/api/tenant/reports/export?dataset=alerts&format=csv&${q()}`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/csv");
    expect(r.headers["content-disposition"]).toMatch(/attachment; filename="lensmon-alerts-.*\.csv"/);
    expect(r.headers["cache-control"]).toBe("no-store");
    const text = r.rawPayload.toString("utf8");
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).trim().split("\r\n");
    expect(lines[0]).toMatch(/^First seen,Camera,Branch,Type,Priority/);
    expect(lines).toHaveLength(4);
    expect(text).toContain(",'=cmd|'/c calc'!A1,");
    expect(text).not.toMatch(/(^|,)=cmd/m);
  });

  it("viewer exports contain only their cameras", async () => {
    const csv = (await viewerA.get(`/api/tenant/reports/export?dataset=alerts&format=csv&${q()}`)).rawPayload.toString("utf8");
    expect(csv.trim().split("\r\n")).toHaveLength(3);
    expect(csv).not.toContain("Dock A3");
    const pdf = await viewerA.get(`/api/tenant/reports/export?dataset=summary&format=pdf&${q()}`);
    const text = pdfText(pdf.rawPayload);
    expect(text).toContain("Front Gate A1");
    expect(text).not.toContain("Dock A3");
    expect(text).not.toContain("AI frames analysed");
  });

  it("XLSX workbook has a summary sheet and one sheet per section", async () => {
    const r = await adminA.get(`/api/tenant/reports/export?dataset=summary&format=xlsx&${q()}`);
    expect(r.headers["content-type"]).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const files = unzipSync(new Uint8Array(r.rawPayload));
    const wb = strFromU8(files["xl/workbook.xml"]!);
    for (const name of ["Summary", "Daily", "Alerts by type", "Branches", "Cameras"]) expect(wb).toContain(`name="${name}"`);
    const cams = strFromU8(files["xl/worksheets/sheet5.xml"]!);
    expect(cams).toContain("Front Gate A1");
    expect(cams).toContain("Dock A3");
    expect(cams).toContain("<v>80</v>");                         // uptime stored as a number
    expect(cams).not.toContain("Bravo");
  });

  it("PDF summary has the tenant, period figures and page numbers", async () => {
    const r = await adminA.get(`/api/tenant/reports/export?dataset=summary&format=pdf&${q()}`);
    expect(r.headers["content-type"]).toBe("application/pdf");
    expect(r.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    const text = pdfText(r.rawPayload);
    expect(text).toContain("Monitoring summary");
    expect(text).toContain("RepA");
    expect(text).toContain("66.67%");
    expect(text).toMatch(/Page 1 of \d/);
    expect(text).not.toContain("Bravo");
  });

  it("exports are audited", async () => {
    await adminA.get(`/api/tenant/reports/export?dataset=cameras&format=csv&${q()}`);
    const row = (await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query(
      "SELECT metadata FROM audit_logs WHERE tenant_id = $1 AND action = 'report.exported' ORDER BY created_at DESC LIMIT 1", [A.id]))).rows[0];
    expect(row.metadata).toMatchObject({ dataset: "cameras", format: "csv", rows: 3 });
  });

  it("rejects unknown datasets and formats", async () => {
    expect((await adminA.get(`/api/tenant/reports/export?dataset=users&format=csv&${q()}`)).statusCode).toBe(400);
    expect((await adminA.get(`/api/tenant/reports/export?dataset=alerts&format=docx&${q()}`)).statusCode).toBe(400);
  });

  it("CSV writer quotes and neutralises every risky cell", () => {
    const out = toCsv({ title: "t", columns: [{ key: "a", label: "A" }, { key: "n", label: "N", kind: "int" }],
      rows: [{ a: "+SUM(1)", n: -5 }, { a: "say \"hi\", ok", n: 2 }, { a: "@x", n: null }, { a: "\tTab", n: 1 }] }).toString("utf8");
    expect(out).toBe("﻿A,N\r\n'+SUM(1),-5\r\n\"say \"\"hi\"\", ok\",2\r\n'@x,\r\n'\tTab,1\r\n");
  });
});

describe("platform reports", () => {
  it("Super Admin sees every client's usage and revenue", async () => {
    const s = (await owner.get(`/api/platform/reports/summary?${q()}`)).json();
    const a = s.tenantRows.find((t: { id: string }) => t.id === A.id);
    const b = s.tenantRows.find((t: { id: string }) => t.id === B.id);
    expect(a).toMatchObject({ cameras: 3, alerts: 3, ai_events: 3 });
    expect(b).toMatchObject({ cameras: 1, alerts: 5 });
    expect(s.revenue).toHaveProperty("net_paise");
  });

  it("exports XLSX and PDF", async () => {
    const x = await owner.get(`/api/platform/reports/export?format=xlsx&${q()}`);
    expect(x.statusCode).toBe(200);
    const wb = strFromU8(unzipSync(new Uint8Array(x.rawPayload))["xl/workbook.xml"]!);
    expect(wb).toContain('name="Clients"');
    const p = await owner.get(`/api/platform/reports/export?format=pdf&${q()}`);
    expect(pdfText(p.rawPayload)).toContain("Platform report");
    expect((await adminA.get(`/api/platform/reports/export?format=csv&${q()}`)).statusCode).toBe(403);
  });
});
