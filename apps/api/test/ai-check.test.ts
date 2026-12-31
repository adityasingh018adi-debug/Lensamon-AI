/** "AI check" (photo + reason) and "Start AI on all cameras". */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scheduleActive, verdict, type CheckInput, type CheckRule, type Detection } from "../src/ai/check.js";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

const person: Detection = { label: "person", confidence: 0.8, box: [0.1, 0.1, 0.3, 0.9] };
const rule = (over: Partial<CheckRule> = {}): CheckRule => ({ id: "r", name: "Person", detection_type: "person", object_classes: [], confidence_threshold: 0.5, schedule: null, zone_name: null, zone_polygon: null, ...over });
const noon = new Date("2026-06-10T06:30:00Z"); // Wednesday 12:00 in India
const base = (over: Partial<CheckInput> = {}): CheckInput => ({ cameraStatus: "online", aiEnabled: true, aiStatus: "active", aiMessage: null, aiLastSeen: noon,
  planActive: true, planTypes: ["person"], rules: [rule()], exclude: [], detections: [person], hasPhoto: true, now: noon, ...over });
const night = { tz: "Asia/Kolkata", windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: "23:30", end: "08:30" }] };

describe("reasons", () => {
  it("follows overnight schedules in India time", () => {
    expect(scheduleActive(night, noon)).toBe(false);
    expect(scheduleActive(night, new Date("2026-06-10T18:30:00Z"))).toBe(true); // 00:00
    expect(scheduleActive(night, new Date("2026-06-10T03:00:00Z"))).toBe(false); // 08:30
    const wed = { windows: [{ days: [3], start: "22:00", end: "06:00" }] };
    expect(scheduleActive(wed, new Date("2026-06-10T22:00:00Z"))).toBe(true); // Thursday 03:30 belongs to Wednesday night
    expect(scheduleActive(wed, new Date("2026-06-09T22:00:00Z"))).toBe(false);
  });
  it.each([
    [{}, "alert", "match"], [{ aiEnabled: false }, "problem", "ai_off"], [{ rules: [] }, "problem", "no_rule"], [{ hasPhoto: false }, "problem", "no_video"],
    [{ detections: null }, "problem", "engine"], [{ planActive: false }, "problem", "subscription"], [{ planTypes: [] }, "problem", "plan"],
    [{ aiStatus: "pending", aiLastSeen: null }, "ok", "starting"], [{ aiLastSeen: new Date(noon.getTime() - 6 * 60_000) }, "problem", "engine"],
    [{ aiStatus: "error", aiMessage: "x" }, "problem", "engine"], [{ detections: [] }, "ok", "clear"], [{ rules: [rule({ schedule: night })] }, "ok", "resting"],
    [{ detections: [{ ...person, confidence: 0.4 }] }, "ok", "clear"],
    [{ rules: [rule({ zone_name: "Store", zone_polygon: [[0.5, 0], [1, 0], [1, 1], [0.5, 1]] })] }, "ok", "clear"],
    [{ rules: [rule({ zone_name: "Store", zone_polygon: [[0, 0], [0.5, 0], [0.5, 1], [0, 1]] })] }, "alert", "match"],
    [{ exclude: [[[0, 0], [0.5, 0], [0.5, 1], [0, 1]]] }, "ok", "clear"],
  ] as [Partial<CheckInput>, string, string][])("%j", (over, state, code) => {
    expect(verdict(base(over))).toMatchObject({ state, code });
  });
});

describe("routes", () => {
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(50, 1), Buffer.from([0xff, 0xd9])]);
  let t: TestCtx, A: Awaited<ReturnType<typeof createTenant>>, B: typeof A, admin: Agent, viewer: Agent, other: Agent;
  let cam: string, cam2: string, camB: string;
  const urls: string[] = [];
  let grabFails = false;
  const add = (tn: typeof A, name: string) => t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
    `INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, host, port, rtsp_path, rtsp_sub_path, status)
     VALUES ($1, $2, $3, 'rtsp', 'direct', 'cam.example.com', 554, '/main', '/sub', 'online') RETURNING id`, [tn.id, tn.branchId, name])).rows[0].id as string);
  const rules = () => t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query("SELECT camera_id, name, schedule, detection_type, notify_channels FROM ai_rules WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY camera_id, detection_type", [A.id])).rows);

  beforeAll(async () => {
    t = await makeApp({ env: { AI_SERVICE_TOKEN: "ai-service-token-ai-service-token-0123", MEDIA_GATEWAY_ENABLED: "true", MEDIA_HOOK_SECRET: "hook-secret-hook-secret-hook-secret",
      MEDIAMTX_API_PASSWORD: "mediamtx-api-password-0123456789", MEDIA_TOKEN_SECRET: "media-token-secret-media-token-secret" },
      overrides: { grab: async (u) => { urls.push(u); if (grabFails) throw new Error("no video"); return JPEG; }, detect: async () => [person] } });
    A = await createTenant(t.db, "ChkA"); B = await createTenant(t.db, "ChkB");
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE code = 'professional'), camera_limit = 16 WHERE tenant_id = $1", [A.id]));
    cam = await add(A, "Kitchen"); cam2 = await add(A, "Store"); camB = await add(B, "B");
    admin = await new Agent(t.app).login(A.adminEmail); viewer = await new Agent(t.app).login(A.viewerEmail); other = await new Agent(t.app).login(B.adminEmail);
  });
  afterAll(async () => { await t.app.close(); await t.db.close(); });

  it("shows a photo and says AI is off, without leaking the gateway login or saving the photo", async () => {
    const r = await admin.post(`/api/tenant/cameras/${cam}/ai/check`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ seen: "1 person", result: { state: "problem", code: "ai_off" } });
    expect(r.json().photo).toMatch(/^data:image\/jpeg;base64,/);
    expect(urls.at(-1)).toContain(`cam/${cam}/sub`);
    expect(r.body).not.toContain("mediamtx-api-password");
    expect((await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT 1 FROM media_objects WHERE camera_id = $1", [cam]))).rowCount).toBe(0);
  });

  it("is only for camera managers of the same company", async () => {
    const before = urls.length;
    expect((await viewer.post(`/api/tenant/cameras/${cam}/ai/check`)).statusCode).toBe(403);
    expect((await viewer.post("/api/tenant/ai/start-all", { hours: null })).statusCode).toBe(403);
    expect((await other.post(`/api/tenant/cameras/${cam}/ai/check`)).statusCode).toBe(404);
    expect(urls.length).toBe(before);
  });

  it("starts AI on every camera, keeps rules people made, and can be pressed again", async () => {
    expect((await admin.post(`/api/tenant/cameras/${cam2}/rules`, { name: "Mine", detectionType: "person" })).statusCode).toBe(200);
    const first = await admin.post("/api/tenant/ai/start-all", { hours: { start: "23:30", end: "08:30" } });
    expect(first.json()).toEqual({ cameras: 2, turnedOn: 2, rulesAdded: 3, rulesUpdated: 0, rulesKept: 1 });
    expect((await rules()).find((r) => r.camera_id === cam && r.detection_type === "person").schedule.windows[0]).toMatchObject({ start: "23:30", end: "08:30" });
    const again = await admin.post("/api/tenant/ai/start-all", { hours: null });
    expect(again.json()).toEqual({ cameras: 2, turnedOn: 0, rulesAdded: 0, rulesUpdated: 3, rulesKept: 1 });
    const all = await rules();
    expect(all).toHaveLength(4);
    expect(all.find((r) => r.camera_id === cam && r.detection_type === "person").schedule).toBeNull();
    expect((await admin.get("/api/tenant/ai/overview")).json().starter).toEqual({ hours: null, email: false });
    // Another company is untouched.
    expect((await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT ai_enabled FROM cameras WHERE id = $1", [camB]))).rows[0].ai_enabled).toBe(false);
    expect((await admin.post("/api/tenant/ai/start-all", { hours: { start: "09:00", end: "09:00" } })).statusCode).toBe(400);
  });

  it("matches a rule once AI is running, and explains a missing picture", async () => {
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE cameras SET ai_status = 'active', ai_last_seen_at = now() WHERE id = $1", [cam]));
    expect((await admin.post(`/api/tenant/cameras/${cam}/ai/check`)).json().result).toMatchObject({ state: "alert", code: "match" });
    grabFails = true;
    const r = (await admin.post(`/api/tenant/cameras/${cam}/ai/check`)).json();
    grabFails = false;
    expect(r).toMatchObject({ photo: null, result: { state: "problem", code: "no_video" } });
  });
});
