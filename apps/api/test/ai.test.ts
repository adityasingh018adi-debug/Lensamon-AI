import pg from "pg";
import { TEST_MIGRATOR_URL } from "./env.js";
/**
 * Phase 4: AI rules and zones, the internal AI service API, event ingestion (idempotency,
 * grouping into alerts), notifications (in-app + email delivery), the alerts centre, snapshots,
 * plan gating, permissions and tenant isolation.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { ConsoleMailer, UnconfiguredMailer, type Mailer } from "../src/lib/mailer.js";
import { escalateDue, pruneAiData, sendDueEmails } from "../src/workers/notifications.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

const AI_TOKEN = "ai-service-token-ai-service-token-0123";
const HOOK_KEY = "hook-secret-hook-secret-hook-secret";
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9])]);
const ZONE = [[0.5, 0], [1, 0], [1, 1], [0.5, 1]];
const log = { info: () => {}, warn: () => {} };

let t: TestCtx;
let noAi: TestCtx;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
let adminA: Agent, viewerA: Agent, adminB: Agent;
let viewer2A: { id: string; email: string };
let camA: string, camA2: string, camB: string;

const internal = (method: "GET" | "POST", url: string, payload?: unknown, token: string | null = AI_TOKEN) =>
  t.app.inject({ method, url: `/api/internal/ai${url}`, payload: payload as object | undefined, headers: token ? { authorization: `Bearer ${token}` } : {} });

async function insertCamera(tenantId: string, branchId: string, name: string, sub = true) {
  return t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
    `INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, host, port, rtsp_path, rtsp_sub_path, status)
     VALUES ($1, $2, $3, 'rtsp', 'direct', 'cam.example.com', 554, '/main', $4, 'online') RETURNING id`,
    [tenantId, branchId, name, sub ? "/sub" : null])).rows[0].id as string);
}

const event = (over: Record<string, unknown>) => ({
  eventId: randomUUID(), detectionType: "intrusion", label: "person", confidence: 0.87, bbox: [0.6, 0.2, 0.7, 0.8],
  objectCount: 1, trackId: 4, message: "Intrusion: a person entered Loading bay", frameTs: new Date().toISOString(),
  inferenceMs: 18, snapshotJpeg: JPEG.toString("base64"), ...over,
});

beforeAll(async () => {
  t = await makeApp({ env: { AI_SERVICE_TOKEN: AI_TOKEN, MEDIA_GATEWAY_ENABLED: "true", MEDIA_HOOK_SECRET: HOOK_KEY,
    MEDIAMTX_API_PASSWORD: "mediamtx-api-password-0123456789", MEDIA_TOKEN_SECRET: "media-token-secret-media-token-secret" } });
  noAi = await makeApp();
  A = await createTenant(t.db, "AiA");
  B = await createTenant(t.db, "AiB");
  // A is on Professional (all AI types + email); B stays on Starter (person detection + email).
  await t.db.tx(SYSTEM_CONTEXT, async (c) => {
    await c.query("UPDATE subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE code = 'professional'), camera_limit = 16 WHERE tenant_id = $1", [A.id]);
    viewer2A = (await c.query(
      `INSERT INTO tenant_users (tenant_id, role, email, full_name, password_hash, status)
       SELECT $1, 'client_viewer', $2, 'Second Viewer', password_hash, 'active' FROM tenant_users WHERE id = $3 RETURNING id, email`,
      [A.id, `viewer2-${A.slug}@x.test`, A.viewerId])).rows[0];
  });
  camA = await insertCamera(A.id, A.branchId, "Loading Bay");
  camA2 = await insertCamera(A.id, A.branchId, "Store Room", false);
  camB = await insertCamera(B.id, B.branchId, "B Gate");
  await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("INSERT INTO user_camera_grants (tenant_id, user_id, camera_id) VALUES ($1, $2, $3)", [A.id, A.viewerId, camA]));
  adminA = await new Agent(t.app).login(A.adminEmail);
  viewerA = await new Agent(t.app).login(A.viewerEmail);
  adminB = await new Agent(t.app).login(B.adminEmail);
});

afterAll(async () => {
  await t.app.close(); await t.db.close();
  await noAi.app.close(); await noAi.db.close();
});

let zoneId: string;
let ruleId: string;
let personRuleB: string;

describe("AI set-up: plan gating, zones and rules", () => {
  it("turning AI on needs the AI service and an AI plan", async () => {
    const off = await new Agent(noAi.app).login(A.adminEmail);
    const r = await off.put(`/api/tenant/cameras/${camA}/ai`, { enabled: true });
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe("ai_unavailable");
    const on = await adminA.put(`/api/tenant/cameras/${camA}/ai`, { enabled: true });
    expect(on.statusCode).toBe(200);
    expect(on.json().camera).toMatchObject({ ai_enabled: true, ai_status: "pending" });
    expect((await adminB.put(`/api/tenant/cameras/${camB}/ai`, { enabled: true })).statusCode).toBe(200);
  });

  it("validates zones and refuses coordinates outside the picture", async () => {
    const bad = await adminA.post(`/api/tenant/cameras/${camA}/zones`, { name: "Bad", polygon: [[0, 0], [1.2, 0], [1, 1]] });
    expect(bad.statusCode).toBe(400);
    const two = await adminA.post(`/api/tenant/cameras/${camA}/zones`, { name: "Line", polygon: [[0, 0], [1, 1]] });
    expect(two.statusCode).toBe(400);
    const z = await adminA.post(`/api/tenant/cameras/${camA}/zones`, { name: "Loading bay", polygon: ZONE });
    expect(z.statusCode).toBe(200);
    zoneId = z.json().zone.id;
    const ex = await adminA.post(`/api/tenant/cameras/${camA}/zones`, { name: "Road", kind: "exclude", polygon: [[0, 0], [0.2, 0], [0.2, 0.2]] });
    expect(ex.statusCode).toBe(200);
    // an ignore zone cannot be a rule's area
    const r = await adminA.post(`/api/tenant/cameras/${camA}/rules`, { name: "X", detectionType: "person", zoneId: ex.json().zone.id });
    expect(r.statusCode).toBe(400);
  });

  it("intrusion needs a zone; tamper cannot have one; schedule and time zone are validated", async () => {
    expect((await adminA.post(`/api/tenant/cameras/${camA}/rules`, { name: "No zone", detectionType: "intrusion" })).statusCode).toBe(400);
    expect((await adminA.post(`/api/tenant/cameras/${camA}/rules`, { name: "T", detectionType: "tamper", zoneId })).statusCode).toBe(400);
    const badTz = await adminA.post(`/api/tenant/cameras/${camA}/rules`, { name: "Night", detectionType: "person",
      schedule: { tz: "Mars/Olympus", windows: [{ days: [1], start: "22:00", end: "06:00" }] } });
    expect(badTz.statusCode).toBe(400);
    const badTime = await adminA.post(`/api/tenant/cameras/${camA}/rules`, { name: "Night", detectionType: "person",
      schedule: { tz: "Asia/Kolkata", windows: [{ days: [1], start: "25:00", end: "06:00" }] } });
    expect(badTime.statusCode).toBe(400);
  });

  it("creates an intrusion rule with email for a plan that includes it", async () => {
    const r = await adminA.post(`/api/tenant/cameras/${camA}/rules`, {
      name: "Loading bay after hours", detectionType: "intrusion", zoneId, priority: "high", minDurationSec: 2, cooldownSec: 120,
      notifyChannels: ["in_app", "email"], schedule: { tz: "Asia/Kolkata", windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: "00:00", end: "00:00" }] },
    });
    expect(r.statusCode).toBe(200);
    ruleId = r.json().rule.id;
    expect(r.json().rule).toMatchObject({ detection_type: "intrusion", priority: "high", zone_id: zoneId, confidence_threshold: 0.5 });
  });

  it("refuses rule types outside the plan (Starter has person detection only)", async () => {
    const z = await adminB.post(`/api/tenant/cameras/${camB}/zones`, { name: "Gate", polygon: ZONE });
    const r = await adminB.post(`/api/tenant/cameras/${camB}/rules`, { name: "Intrusion", detectionType: "intrusion", zoneId: z.json().zone.id });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe("rule_type_not_in_plan");
    const p = await adminB.post(`/api/tenant/cameras/${camB}/rules`, { name: "People at gate", detectionType: "person" });
    expect(p.statusCode).toBe(200);
    personRuleB = p.json().rule.id;
  });

  it("a zone used by a rule cannot be deleted", async () => {
    const r = await adminA.del(`/api/tenant/zones/${zoneId}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("zone_in_use");
  });

  it("viewers cannot change AI set-up, and other tenants cannot see it", async () => {
    expect((await viewerA.get(`/api/tenant/cameras/${camA}/ai`)).statusCode).toBe(403);
    expect((await viewerA.post(`/api/tenant/cameras/${camA}/rules`, { name: "x", detectionType: "person" })).statusCode).toBe(403);
    expect((await adminB.get(`/api/tenant/cameras/${camA}/ai`)).statusCode).toBe(404);
    expect((await adminB.patch(`/api/tenant/rules/${ruleId}`, { name: "hijack" })).statusCode).toBe(404);
    expect((await adminB.del(`/api/tenant/zones/${zoneId}`)).statusCode).toBe(404);
    const cfg = (await adminA.get(`/api/tenant/cameras/${camA}/ai`)).json();
    expect(cfg.rules).toHaveLength(1);
    expect(cfg.zones).toHaveLength(2);
    expect(cfg.ruleTypes.find((x: { type: string }) => x.type === "loitering").allowed).toBe(true);
  });
});

describe("internal AI service API", () => {
  it("requires the service token", async () => {
    expect((await internal("GET", "/assignments", undefined, null)).statusCode).toBe(401);
    expect((await internal("GET", "/assignments", undefined, "wrong-token-wrong-token-wrong")).statusCode).toBe(401);
    // and is not reachable with a user session either
    expect((await adminA.get("/api/internal/ai/assignments")).statusCode).toBe(401);
  });

  it("registers only models with an allowed licence", async () => {
    expect((await internal("POST", "/models", { name: "SomeYOLO", version: "8", licence: "AGPL-3.0", task: "detection" })).statusCode).toBe(400);
    const ok = await internal("POST", "/models", { name: "YOLOX-Tiny", version: "0.1.1rc0", licence: "Apache-2.0", task: "detection",
      sha256: "427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb942bc1cc70b0f7", labels: ["person"] });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().modelId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("assigns only AI-enabled cameras with active, plan-allowed rules", async () => {
    const r = (await internal("GET", "/assignments")).json();
    const a = r.cameras.find((x: { id: string }) => x.id === camA);
    expect(a.streamPath).toBe(`cam/${camA}/sub`);
    expect(a.rules).toHaveLength(1);
    expect(a.rules[0]).toMatchObject({ id: ruleId, type: "intrusion", minDurationSec: 2, zone: { id: zoneId, name: "Loading bay" } });
    expect(a.excludeZones).toHaveLength(1);
    expect(r.cameras.find((x: { id: string }) => x.id === camA2)).toBeUndefined(); // AI off
    expect(r.cameras.find((x: { id: string }) => x.id === camB).rules.map((x: { type: string }) => x.type)).toEqual(["person"]);
  });

  it("a rule whose type leaves the plan stops being assigned", async () => {
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE code = 'starter') WHERE tenant_id = $1", [A.id]));
    const r = (await internal("GET", "/assignments")).json();
    expect(r.cameras.find((x: { id: string }) => x.id === camA)).toBeUndefined();
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE code = 'professional') WHERE tenant_id = $1", [A.id]));
  });

  it("records per-camera analysis status", async () => {
    await internal("POST", "/status", { cameras: [{ id: camA, status: "error", message: "AI cannot read the video: 404", fps: 0 }] });
    let cam = (await adminA.get(`/api/tenant/cameras/${camA}/ai`)).json().camera;
    expect(cam).toMatchObject({ ai_status: "error", ai_status_message: "AI cannot read the video: 404" });
    await internal("POST", "/status", { cameras: [{ id: camA, status: "active", fps: 1.9 }, { id: camA2, status: "active" }] });
    cam = (await adminA.get(`/api/tenant/cameras/${camA}/ai`)).json().camera;
    expect(cam).toMatchObject({ ai_status: "active", ai_status_message: null, ai_fps: 1.9 });
    // a camera with AI off is not marked active
    const off = await t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query("SELECT ai_status FROM cameras WHERE id = $1", [camA2])).rows[0]);
    expect(off.ai_status).toBe("disabled");
  });

  it("frames analysed are metered per tenant (AI-enabled cameras only)", async () => {
    const frames = async () => (await adminA.get("/api/tenant/overview")).json().usage.ai_frames_30d as number;
    const before = await frames();
    await internal("POST", "/status", { cameras: [{ id: camA, status: "active", frames: 120 }, { id: camA2, status: "active", frames: 50 }] });
    await internal("POST", "/status", { cameras: [{ id: camA, status: "active", frames: 30 }] });
    expect(await frames()).toBe(before + 150);
  });

  it("the media gateway lets the AI service read only AI-enabled cameras", async () => {
    const hook = (path: string, password: string) => t.app.inject({ method: "POST", url: `/api/internal/media/auth?key=${HOOK_KEY}`,
      payload: { user: "ai", password, action: "read", path, protocol: "rtsp", ip: "127.0.0.1" } });
    expect((await hook(`cam/${camA}/sub`, AI_TOKEN)).statusCode).toBe(200);
    expect((await hook(`cam/${camA2}/main`, AI_TOKEN)).statusCode).toBe(403);
    expect((await hook(`cam/${camA}/sub`, "not-the-token-not-the-token")).statusCode).toBe(403);
  });
});

let alertId: string;
let firstTs: Date;

describe("events -> alerts", () => {
  it("first event opens a high-priority alert and notifies everyone who can see the camera", async () => {
    firstTs = new Date();
    const r = await internal("POST", "/events", event({ cameraId: camA, ruleId, frameTs: firstTs.toISOString() }));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ duplicate: false, newAlert: true, notified: 2 }); // admin + granted viewer
    alertId = r.json().alertId;
    const n = await t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
      "SELECT user_id, channel, status FROM notifications WHERE alert_id = $1 ORDER BY channel, user_id", [alertId])).rows);
    const users = n.filter((x) => x.channel === "in_app").map((x) => x.user_id).sort();
    expect(users).toEqual([A.adminId, A.viewerId].sort());
    expect(users).not.toContain(viewer2A.id); // not granted this camera
    // email: high priority, rule asks for email, both users default to "high and above"
    expect(n.filter((x) => x.channel === "email" && x.status === "pending")).toHaveLength(2);
  });

  it("a retried delivery of the same event is ignored (duplicate suppression)", async () => {
    const ev = event({ cameraId: camA, ruleId, frameTs: new Date(firstTs.getTime() + 5000).toISOString() });
    const first = (await internal("POST", "/events", ev)).json();
    expect(first.duplicate).toBe(false);
    const again = (await internal("POST", "/events", ev)).json();
    expect(again).toMatchObject({ duplicate: true, alertId: null, newAlert: false });
    const al = (await adminA.get(`/api/tenant/alerts/${alertId}`)).json().alert;
    expect(al.event_count).toBe(2); // first event + this one, once
  });

  it("further events in the grouping window join the same alert without new notifications", async () => {
    const r = (await internal("POST", "/events", event({ cameraId: camA, ruleId, confidence: 0.95, frameTs: new Date(firstTs.getTime() + 60_000).toISOString() }))).json();
    expect(r).toMatchObject({ alertId, newAlert: false, notified: 0 });
    const d = (await adminA.get(`/api/tenant/alerts/${alertId}`)).json();
    expect(d.alert).toMatchObject({ event_count: 3, max_confidence: 0.95, status: "notified", priority: "high" });
    expect(d.events).toHaveLength(3);
    expect(d.events[0].snapshot_url).toMatch(/^\/api\/tenant\/media\/snapshots\/[0-9a-f-]{36}\.jpg$/);
    const n = await t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query("SELECT count(*)::int AS n FROM notifications WHERE alert_id = $1 AND channel = 'in_app'", [alertId])).rows[0].n);
    expect(n).toBe(2);
  });

  it("after a quiet period a new alert starts and the old one stays as it was", async () => {
    const later = new Date(firstTs.getTime() + 60_000 + 31 * 60_000);
    const r = (await internal("POST", "/events", event({ cameraId: camA, ruleId, frameTs: later.toISOString() }))).json();
    expect(r.newAlert).toBe(true);
    expect(r.alertId).not.toBe(alertId);
    const old = (await adminA.get(`/api/tenant/alerts/${alertId}`)).json().alert;
    expect(old.status).toBe("notified"); // still needs attention
    const list = (await adminA.get(`/api/tenant/alerts?cameraId=${camA}`)).json();
    expect(list.alerts.map((x: { id: string }) => x.id)).toEqual([r.alertId, alertId]);
    expect(list.counts.high).toBe(2);
  });

  it("rejects events for disabled rules, AI-off cameras, other tenants' cameras and non-JPEG snapshots", async () => {
    expect((await internal("POST", "/events", event({ cameraId: camA2, ruleId }))).statusCode).toBe(409);
    expect((await internal("POST", "/events", event({ cameraId: camB, ruleId }))).statusCode).toBe(409); // A's rule on B's camera
    expect((await internal("POST", "/events", event({ cameraId: camA, ruleId, snapshotJpeg: Buffer.from("<svg/>").toString("base64") }))).statusCode).toBe(400);
    const dis = await adminA.post(`/api/tenant/cameras/${camA}/rules`, { name: "Off", detectionType: "person", isEnabled: false });
    expect((await internal("POST", "/events", event({ cameraId: camA, ruleId: dis.json().rule.id }))).statusCode).toBe(409);
  });

  it("an event for a camera whose tenant is suspended is refused", async () => {
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE tenants SET status = 'suspended' WHERE id = $1", [B.id]));
    expect((await internal("POST", "/events", event({ cameraId: camB, ruleId: personRuleB, detectionType: "person" }))).statusCode).toBe(409);
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE tenants SET status = 'active' WHERE id = $1", [B.id]));
    adminB = await new Agent(t.app).login(B.adminEmail); // suspension ended the old session
  });
});

describe("alert emails", () => {
  it("sends pending alert emails and records them as sent", async () => {
    const mailer = new ConsoleMailer();
    const r = await sendDueEmails(t.db, mailer, log, 100);
    expect(r.sent).toBeGreaterThanOrEqual(2);
    const mine = mailer.outbox.filter((m) => m.to === A.adminEmail);
    expect(mine.length).toBeGreaterThanOrEqual(1);
    expect(mine[0]!.subject).toContain("High: Intrusion at Loading Bay");
    expect(mine[0]!.text).toContain(`/app/alerts/${alertId}`);
    expect(mine[0]!.text).not.toContain("base64"); // no snapshot in email
  });

  it("retries failed deliveries later, and gives up when email is not configured", async () => {
    const fresh = (await internal("POST", "/events", event({ cameraId: camA, ruleId, frameTs: new Date(Date.now() + 3 * 3600_000).toISOString() }))).json();
    expect(fresh.newAlert).toBe(true);
    const failing: Mailer = { delivers: true, send: async () => { throw new Error("SMTP 451 try later"); } };
    const r = await sendDueEmails(t.db, failing, log, 100);
    expect(r.failed).toBeGreaterThanOrEqual(1);
    const row = await t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
      "SELECT status, attempts, last_error, next_retry_at > now() AS later FROM notifications WHERE alert_id = $1 AND channel = 'email' LIMIT 1", [fresh.alertId])).rows[0]);
    expect(row).toMatchObject({ status: "failed", attempts: 1, last_error: "SMTP 451 try later", later: true });
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE notifications SET next_retry_at = now() WHERE alert_id = $1", [fresh.alertId]));
    await sendDueEmails(t.db, new UnconfiguredMailer(), log, 100);
    const after = await t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
      "SELECT status, last_error, next_retry_at FROM notifications WHERE alert_id = $1 AND channel = 'email' LIMIT 1", [fresh.alertId])).rows[0]);
    expect(after).toMatchObject({ status: "failed", last_error: "Email delivery is not configured", next_retry_at: null });
  });

  it("respects each user's email preference", async () => {
    expect((await viewerA.put("/api/tenant/notification-preferences", { alertEmailMinPriority: "none" })).statusCode).toBe(200);
    const r = (await internal("POST", "/events", event({ cameraId: camA, ruleId, frameTs: new Date(Date.now() + 6 * 3600_000).toISOString() }))).json();
    const emails = await t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
      "SELECT user_id FROM notifications WHERE alert_id = $1 AND channel = 'email'", [r.alertId])).rows.map((x) => x.user_id));
    expect(emails).toEqual([A.adminId]);
  });
});

describe("alerts centre", () => {
  it("viewers see alerts only for cameras granted to them and cannot act", async () => {
    const v = (await viewerA.get("/api/tenant/alerts")).json();
    expect(v.alerts.length).toBeGreaterThan(0);
    expect(v.canManage).toBe(false);
    expect((await viewerA.post(`/api/tenant/alerts/${alertId}/actions`, { action: "acknowledge" })).statusCode).toBe(403);
    const v2 = await new Agent(t.app).login(viewer2A.email);
    expect((await v2.get("/api/tenant/alerts")).json().alerts).toHaveLength(0);
    expect((await v2.get(`/api/tenant/alerts/${alertId}`)).statusCode).toBe(404);
  });

  it("other tenants cannot see the alert or its snapshot", async () => {
    expect((await adminB.get(`/api/tenant/alerts/${alertId}`)).statusCode).toBe(404);
    expect((await adminB.post(`/api/tenant/alerts/${alertId}/actions`, { action: "resolve" })).statusCode).toBe(404);
    const snap = (await adminA.get(`/api/tenant/alerts/${alertId}`)).json().alert.snapshot_url;
    expect((await adminB.get(snap)).statusCode).toBe(404);
    const own = await adminA.get(snap);
    expect(own.statusCode).toBe(200);
    expect(own.headers["content-type"]).toBe("image/jpeg");
    expect(own.headers["cache-control"]).toContain("private");
    expect(own.rawPayload.equals(JPEG)).toBe(true);
  });

  it("snapshots are isolated by row-level security in the database too", async () => {
    const key = (await adminA.get(`/api/tenant/alerts/${alertId}`)).json().alert.snapshot_url.split("/media/")[1];
    const asB = await t.db.tx({ tenantId: B.id, userId: B.adminId, isPlatformAdmin: false }, async (c) => (await c.query("SELECT key FROM media_objects WHERE key = $1", [key])).rowCount);
    expect(asB).toBe(0);
  });

  it("acknowledge -> resolve, with history; closed alerts cannot be acknowledged", async () => {
    expect((await adminA.post(`/api/tenant/alerts/${alertId}/actions`, { action: "comment" })).statusCode).toBe(400);
    expect((await adminA.post(`/api/tenant/alerts/${alertId}/actions`, { action: "acknowledge", note: "Guard sent" })).json().alert.status).toBe("acknowledged");
    const res = await adminA.post(`/api/tenant/alerts/${alertId}/actions`, { action: "resolve", note: "Delivery driver, expected" });
    expect(res.json().alert).toMatchObject({ status: "resolved", resolution_note: "Delivery driver, expected" });
    expect((await adminA.post(`/api/tenant/alerts/${alertId}/actions`, { action: "acknowledge" })).statusCode).toBe(409);
    expect((await adminA.post(`/api/tenant/alerts/${alertId}/actions`, { action: "confirm" })).json().alert.verification).toBe("confirmed");
    const d = (await adminA.get(`/api/tenant/alerts/${alertId}`)).json();
    expect(d.actions.map((x: { action: string }) => x.action)).toEqual(["notified", "acknowledged", "resolved", "confirmed"]);
    expect(d.actions[1].actor_name).toBe("AiA Admin");
    expect(d.alert.acknowledged_by_name).toBe("AiA Admin");
  });

  it("false alarm closes the alert; reopen brings it back without absorbing new detections", async () => {
    const list = (await adminA.get("/api/tenant/alerts?status=active")).json().alerts;
    const id = list[0].id;
    const fp = (await adminA.post(`/api/tenant/alerts/${id}/actions`, { action: "false_positive", note: "Shadow" })).json().alert;
    expect(fp).toMatchObject({ status: "dismissed", verification: "false_positive" });
    expect((await adminA.post(`/api/tenant/alerts/${id}/actions`, { action: "reopen" })).json().alert.status).toBe("acknowledged");
    const counts = (await adminA.get("/api/tenant/alerts")).json().counts;
    expect(counts.false_positive_30d).toBe(1);
  });

  describe("review, assignment, search and escalation", () => {
    const sys = (q: string, p: unknown[] = []) => t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(q, p)).rows);
    const make = async (over: { title?: string; priority?: string; ago?: number; cam?: string; tenant?: { id: string; branchId: string } } = {}) => (await sys(
      `INSERT INTO alerts (tenant_id, camera_id, branch_id, detection_type, priority, status, title, description, first_seen_at, last_seen_at, created_at, dedup_key)
       VALUES ($1, $2, $3, 'person', $4, 'notified', $5, 'Seen near the 100% cotton shelf', now(), now(), now() - make_interval(mins => $6), $7) RETURNING id`,
      [(over.tenant ?? A).id, over.cam ?? camA, (over.tenant ?? A).branchId, over.priority ?? "critical", over.title ?? "Zebra alert", over.ago ?? 0, randomUUID()]))[0].id as string;
    // Later tests count alerts and messages.
    afterAll(() => sys("DELETE FROM alerts WHERE description = 'Seen near the 100% cotton shelf'"));
    const act = (who: Agent, id: string, body: object) => who.post(`/api/tenant/alerts/${id}/actions`, body);

    it("under review is open work: it can be resolved, and it is not new any more", async () => {
      const id = await make();
      expect((await act(adminA, id, { action: "review" })).json().alert).toMatchObject({ status: "under_review" });
      expect((await act(adminA, id, { action: "review" })).statusCode).toBe(409);
      const ids = async (s: string) => (await adminA.get(`/api/tenant/alerts?status=${s}`)).json().alerts.map((x: { id: string }) => x.id);
      expect(await ids("active")).toContain(id);
      expect(await ids("under_review")).toEqual([id]);
      expect(await ids("new")).not.toContain(id);
      expect((await act(adminA, id, { action: "resolve" })).json().alert.status).toBe("resolved");
      expect((await act(adminA, id, { action: "review" })).statusCode).toBe(409);
      expect((await act(adminA, id, { action: "assign", assigneeId: A.adminId })).statusCode).toBe(409);
    });

    it("assigns only to people who can handle the camera's alerts, and tells them", async () => {
      const id = await make();
      expect((await act(adminA, id, { action: "assign" })).statusCode).toBe(400);
      for (const other of [B.adminId, A.viewerId, viewer2A.id]) expect((await act(adminA, id, { action: "assign", assigneeId: other })).statusCode).toBe(400);
      expect((await act(viewerA, id, { action: "assign", assigneeId: A.viewerId })).statusCode).toBe(403);
      expect((await act(adminB, id, { action: "assign", assigneeId: B.adminId })).statusCode).toBe(404);
      await sys(`UPDATE tenant_users SET extra_permissions = '["alerts.manage"]', alert_email_min_priority = 'critical' WHERE id IN ($1, $2)`, [A.viewerId, viewer2A.id]);
      expect((await act(adminA, id, { action: "assign", assigneeId: viewer2A.id })).statusCode).toBe(400); // cannot see this camera
      expect((await adminA.get(`/api/tenant/alerts/${id}`)).json().people.map((p: { id: string }) => p.id).sort()).toEqual([A.adminId, A.viewerId].sort());
      expect((await act(adminA, id, { action: "assign", assigneeId: A.viewerId })).json().alert.assigned_to).toBe(A.viewerId);
      const told = await sys("SELECT user_id, channel FROM notifications WHERE alert_id = $1 AND template = 'alert.assigned' ORDER BY channel", [id]);
      expect(told).toEqual([{ user_id: A.viewerId, channel: "email" }, { user_id: A.viewerId, channel: "in_app" }]);
      const mine = (await viewerA.get("/api/tenant/alerts?assigned=me")).json();
      expect(mine.alerts.map((x: { id: string }) => x.id)).toEqual([id]);
      expect(mine.counts.mine).toBe(1);
      // "Never email me" is respected; the app still tells them.
      await sys("UPDATE tenant_users SET alert_email_min_priority = 'none' WHERE id = $1", [A.viewerId]);
      await act(adminA, id, { action: "assign", assigneeId: A.viewerId });
      expect(await sys("SELECT channel, count(*)::int AS n FROM notifications WHERE alert_id = $1 AND template = 'alert.assigned' GROUP BY 1 ORDER BY 1", [id])).toEqual([{ channel: "email", n: 1 }, { channel: "in_app", n: 2 }]);
      expect((await act(adminA, id, { action: "assign", assigneeId: null })).json().alert.assigned_to).toBeNull();
      const d = (await adminA.get(`/api/tenant/alerts/${id}`)).json();
      expect(d.actions.map((x: { action: string; note: string | null }) => [x.action, x.note])).toEqual([["assigned", "To AiA Viewer"], ["assigned", "To AiA Viewer"], ["unassigned", null]]);
      await act(adminA, id, { action: "dismiss" });
      await sys("UPDATE tenant_users SET extra_permissions = '[]' WHERE id IN ($1, $2)", [A.viewerId, viewer2A.id]);
    });

    it("search finds words and references, treats % as a letter, and stays inside the company", async () => {
      const id = await make({ title: "Giraffe near gate" });
      const find = async (who: Agent, s: string) => (await who.get(`/api/tenant/alerts?status=all&search=${encodeURIComponent(s)}`)).json().alerts.map((x: { id: string }) => x.id);
      expect(await find(adminA, "giraffe loading")).toEqual([id]); // title + camera name
      expect(await find(adminA, `AL-${id.slice(0, 8).toUpperCase()}`)).toEqual([id]);
      expect(await find(adminA, "giraffe 100%")).toEqual([id]);
      expect(await find(adminA, "gir%gate")).toEqual([]);
      expect(await find(adminA, "' OR 1=1 --")).toEqual([]);
      expect(await find(adminB, "giraffe")).toEqual([]);
      const csv = await adminA.get("/api/tenant/alerts/export.csv?status=all&search=giraffe");
      expect(csv.headers["content-type"]).toContain("text/csv");
      expect(csv.body.trim().split("\r\n")).toHaveLength(2);
      expect(csv.body).toContain("Giraffe near gate");
      expect((await adminB.get("/api/tenant/alerts/export.csv?status=all&search=giraffe")).body).not.toContain("Giraffe");
      await act(adminA, id, { action: "dismiss" });
    });

    it("escalates a critical alert once when nobody reacts, and nothing else", async () => {
      expect((await adminA.get("/api/tenant/alert-escalation")).json()).toEqual({ criticalMin: 15, highMin: null });
      expect((await viewerA.put("/api/tenant/alert-escalation", { criticalMin: 5, highMin: 5 })).statusCode).toBe(403);
      expect((await adminA.put("/api/tenant/alert-escalation", { criticalMin: 1, highMin: null })).statusCode).toBe(400);
      const old = await make({ ago: 30 });
      expect(await escalateDue(t.db, "http://x", log)).toBe(0); // older than the setting
      await sys("UPDATE tenants SET escalate_since = now() - interval '3 days' WHERE id IN ($1, $2)", [A.id, B.id]);
      const fresh = await make({ ago: 5 }), high = await make({ ago: 60, priority: "high" }), ancient = await make({ ago: 2000 }), seen = await make({ ago: 30 }), b = await make({ ago: 30, cam: camB, tenant: B });
      await act(adminA, seen, { action: "acknowledge" });
      expect(await escalateDue(t.db, "http://x", log)).toBe(2);
      expect(await escalateDue(t.db, "http://x", log)).toBe(0);
      const esc = await sys("SELECT id FROM alerts WHERE escalated_at IS NOT NULL ORDER BY id");
      expect(esc.map((x) => x.id)).toEqual([old, b].sort());
      const told = await sys("SELECT DISTINCT alert_id, user_id FROM notifications WHERE template = 'alert.escalated'");
      expect(told.find((x) => x.alert_id === old)!.user_id).toBe(A.adminId);
      expect(told.find((x) => x.alert_id === b)!.user_id).toBe(B.adminId);
      expect(told).toHaveLength(2);
      expect((await adminA.put("/api/tenant/alert-escalation", { criticalMin: null, highMin: 30 })).statusCode).toBe(200);
      await sys("UPDATE tenants SET escalate_since = now() - interval '3 days' WHERE id = $1", [A.id]);
      expect(await escalateDue(t.db, "http://x", log)).toBe(1); // only the high one now
      await sys("DELETE FROM alerts WHERE id = ANY($1)", [[old, fresh, high, ancient, seen, b]]);
    });
  });

  it("in-app notifications: unread count, opening the alert marks it read, mark all read", async () => {
    const v = (await viewerA.get("/api/tenant/notifications")).json();
    expect(v.unread).toBeGreaterThan(0);
    const one = v.notifications.find((n: { read_at: string | null }) => !n.read_at);
    await viewerA.get(`/api/tenant/alerts/${one.alert_id}`);
    const after = (await viewerA.get("/api/tenant/notifications")).json();
    expect(after.unread).toBe(v.unread - 1);
    expect((await viewerA.post("/api/tenant/notifications/read", {})).json().marked).toBe(after.unread);
    expect((await viewerA.get("/api/tenant/notifications")).json().unread).toBe(0);
    // notifications are per user: the admin's are untouched
    expect((await adminA.get("/api/tenant/notifications")).json().unread).toBeGreaterThan(0);
  });
});

describe("retention and rule lifecycle", () => {
  it("expired snapshots are deleted and the alert says so", async () => {
    // The app role cannot UPDATE evidence (by design); age the snapshots as the migrator.
    const owner = new pg.Client({ connectionString: TEST_MIGRATOR_URL });
    await owner.connect();
    await owner.query("SELECT set_config('app.is_platform_admin', 'true', false)");
    await owner.query("UPDATE media_objects SET expires_at = now() - interval '1 minute' WHERE tenant_id = $1", [A.id]);
    await owner.end();
    const r = await pruneAiData(t.db, 90);
    expect(r.snapshots).toBeGreaterThan(0);
    const d = (await adminA.get(`/api/tenant/alerts/${alertId}`)).json();
    expect(d.alert).toMatchObject({ snapshot_url: null, snapshot_expired: true });
    expect(d.events[0].snapshot_url).toBeNull();
  });

  it("deleting a rule keeps its alerts; the zone can then be deleted", async () => {
    expect((await adminA.del(`/api/tenant/rules/${ruleId}`)).statusCode).toBe(200);
    expect((await internal("POST", "/events", event({ cameraId: camA, ruleId }))).statusCode).toBe(409);
    expect((await adminA.get(`/api/tenant/alerts/${alertId}`)).json().alert.rule_name).toBe("Loading bay after hours");
    expect((await adminA.del(`/api/tenant/zones/${zoneId}`)).statusCode).toBe(200);
  });

  it("turning AI off removes the camera from assignments", async () => {
    await adminB.put(`/api/tenant/cameras/${camB}/ai`, { enabled: false });
    const r = (await internal("GET", "/assignments")).json();
    expect(r.cameras.find((x: { id: string }) => x.id === camB)).toBeUndefined();
  });
});
