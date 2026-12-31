/** AI boxes on the live view, and area checks with their approved photo. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Detection, LiveFrame } from "../src/ai/check.js";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

const TOKEN = "ai-service-token-ai-service-token-0123";
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(200, 1), Buffer.from([0xff, 0xd9])]);
const box: Detection["box"] = [0.1, 0.1, 0.3, 0.9];
const polygon = [[0.4, 0.4], [0.8, 0.4], [0.8, 0.8], [0.4, 0.8]];

describe("live AI and area checks", () => {
  let t: TestCtx, A: Awaited<ReturnType<typeof createTenant>>, B: typeof A, admin: Agent, viewer: Agent, other: Agent;
  let cam: string, cam2: string, camB: string, zone: string, rule: string;
  let people: Detection[] = [], frames: Record<string, LiveFrame> = {}, asked: string[] = [], down = false;
  const add = (tn: typeof A, name: string) => t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
    `INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, host, port, rtsp_path, rtsp_sub_path, status, ai_enabled, ai_status)
     VALUES ($1, $2, $3, 'rtsp', 'direct', 'cam.example.com', 554, '/main', '/sub', 'online', true, 'active') RETURNING id`, [tn.id, tn.branchId, name])).rows[0].id as string);
  const live = async (who: Agent, ...ids: string[]) => (await who.get(`/api/tenant/ai/live?cameras=${ids.join(",")}`)).json().cameras;
  const internal = (url: string, token = TOKEN) => t.app.inject({ method: "GET", url: `/api/internal/ai${url}`, headers: { authorization: `Bearer ${token}` } });

  beforeAll(async () => {
    t = await makeApp({ env: { AI_SERVICE_TOKEN: TOKEN, MEDIA_GATEWAY_ENABLED: "true", MEDIA_HOOK_SECRET: "hook-secret-hook-secret-hook-secret",
      MEDIAMTX_API_PASSWORD: "mediamtx-api-password-0123456789", MEDIA_TOKEN_SECRET: "media-token-secret-media-token-secret" },
      overrides: { grab: async () => JPEG, detect: async () => people, liveBoxes: async (ids) => { asked = ids; if (down) throw new Error("down"); return frames; } } });
    A = await createTenant(t.db, "LivA"); B = await createTenant(t.db, "LivB");
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE code = 'professional'), camera_limit = 16 WHERE tenant_id = $1", [A.id]));
    cam = await add(A, "Kitchen"); cam2 = await add(A, "Store"); camB = await add(B, "B");
    admin = await new Agent(t.app).login(A.adminEmail); viewer = await new Agent(t.app).login(A.viewerEmail); other = await new Agent(t.app).login(B.adminEmail);
    zone = (await admin.post(`/api/tenant/cameras/${cam}/zones`, { name: "Machine", polygon })).json().zone.id;
  });
  afterAll(async () => { await t.app.close(); await t.db.close(); });

  it("needs an area, and only area checks take area settings", async () => {
    const make = (b: object) => admin.post(`/api/tenant/cameras/${cam}/rules`, b);
    expect((await make({ name: "x", detectionType: "area_check" })).statusCode).toBe(400);
    expect((await make({ name: "x", detectionType: "person", params: { mode: "clean" } })).statusCode).toBe(400);
    const r = await make({ name: "Item left on machine", detectionType: "area_check", zoneId: zone, params: { mode: "items", minChangedPct: 10 }, minDurationSec: 120 });
    expect(r.statusCode).toBe(200);
    rule = r.json().rule.id;
  });

  it("people-count rules: numbers are checked, sent to the AI service and shown live", async () => {
    const make = (b: object) => admin.post(`/api/tenant/cameras/${cam2}/rules`, { name: "No staff", detectionType: "people_count", minDurationSec: 300, ...b });
    expect((await make({})).statusCode).toBe(400);
    expect((await make({ params: { countMode: "below", people: 0 } })).statusCode).toBe(400);
    expect((await make({ params: { countMode: "below", people: 1 }, minDurationSec: 5 })).statusCode).toBe(400);
    expect((await admin.post(`/api/tenant/cameras/${cam2}/rules`, { name: "x", detectionType: "person", params: { people: 2 } })).statusCode).toBe(400);
    const desk = (await admin.post(`/api/tenant/cameras/${cam2}/zones`, { name: "Desk", polygon })).json().zone.id;
    const r = await make({ zoneId: desk, params: { countMode: "below", people: 1 } });
    expect(r.statusCode, r.body).toBe(200);
    const id = r.json().rule.id;
    const sent = (await internal("/assignments")).json().cameras.find((c: { id: string }) => c.id === cam2).rules[0];
    expect(sent).toMatchObject({ type: "people_count", minDurationSec: 300, params: { countMode: "below", people: 1 } });
    frames = { [cam2]: { ageSec: 0.4, looksForPeople: true, detections: [], zones: [{ ruleId: id, zoneId: desk, holding: true, people: 0, boxes: [] }] } };
    expect((await live(admin, cam2))[cam2].zones).toMatchObject([{ name: "Desk", alert: true, people: 0, countMode: "below" }]);
    frames = {};
    const ev = await t.app.inject({ method: "POST", url: "/api/internal/ai/events", headers: { authorization: `Bearer ${TOKEN}` }, payload: { eventId: "7b1c1a52-3c55-4d52-9a55-0f2f6f1a0001", cameraId: cam2, ruleId: id,
      detectionType: "people_count", label: "people_low", confidence: 1, objectCount: 0, message: "No one seen at Desk for 5 min", frameTs: new Date().toISOString() } });
    expect(ev.statusCode, ev.body).toBe(200);
    const alert = (await admin.get(`/api/tenant/alerts/${ev.json().alertId}`)).json().alert;
    expect(alert).toMatchObject({ title: "Staff missing: Store", max_confidence: null });
    await admin.del(`/api/tenant/rules/${id}`);
    expect((await admin.del(`/api/tenant/zones/${desk}`)).statusCode).toBe(200);
  });

  it("takes the approved photo only when nobody is in the area", async () => {
    people = [{ label: "person", confidence: 0.6, box: [0.5, 0.3, 0.6, 0.9] }];
    const no = await admin.post(`/api/tenant/zones/${zone}/reference`);
    expect(no.statusCode).toBe(409);
    expect(no.json().error.code).toBe("person_in_area");
    expect((await internal(`/references/${zone}`)).statusCode).toBe(404);
    people = [{ label: "person", confidence: 0.6, box }]; // away from the area
    expect((await admin.post(`/api/tenant/zones/${zone}/reference`)).statusCode).toBe(200);
    expect((await admin.get(`/api/tenant/zones/${zone}/reference`)).rawPayload.equals(JPEG)).toBe(true);
    expect((await admin.get(`/api/tenant/cameras/${cam}/ai`)).json().zones[0].reference_at).toBeTruthy();
  });

  it("gives the AI service the photo version, and the photo only with its token", async () => {
    const v = async () => (await internal("/assignments")).json().cameras.find((c: { id: string }) => c.id === cam).rules[0].reference;
    const first = await v();
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect((await internal(`/references/${zone}`)).rawPayload.equals(JPEG)).toBe(true);
    expect((await internal(`/references/${zone}`, "wrong")).statusCode).toBe(401);
    await admin.post(`/api/tenant/zones/${zone}/reference`);
    expect(await v()).not.toBe(first);
  });

  it("keeps other companies and viewers away from the photo", async () => {
    for (const who of [viewer, other]) for (const r of [await who.get(`/api/tenant/zones/${zone}/reference`), await who.post(`/api/tenant/zones/${zone}/reference`)]) {
      expect(r.statusCode).toBe(who === viewer ? 403 : 404);
    }
  });

  it("shows boxes and zone states, and says why when there are none", async () => {
    frames = { [cam]: { ageSec: 0.4, looksForPeople: true, detections: [{ label: "person", confidence: 0.8, box }],
      zones: [{ ruleId: rule, zoneId: zone, holding: false, state: "changed", changed: 0.22, boxes: [[0.5, 0.5, 0.6, 0.6]] }] } };
    const r = await live(admin, cam, cam2);
    expect(r[cam]).toMatchObject({ state: "on", detections: [{ label: "person" }], zones: [{ name: "Machine", mode: "items", alert: true, state: "changed", changed: 0.22 }] });
    expect(r[cam2]).toMatchObject({ state: "no_rules", detections: [], zones: [] });
    frames[cam]!.ageSec = 30; // old boxes are never shown as live
    expect((await live(admin, cam))[cam]).toMatchObject({ state: "problem", detections: [] });
    down = true;
    expect((await live(admin, cam))[cam]).toMatchObject({ state: "problem", detections: [] });
    down = false;
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE cameras SET ai_enabled = false WHERE id = $1", [cam2]));
    expect((await live(admin, cam2))[cam2].state).toBe("off");
  });

  it("never returns or asks for cameras the user may not see", async () => {
    frames = Object.fromEntries([cam, camB].map((id) => [id, { ageSec: 0, looksForPeople: true, detections: [{ label: "person", confidence: 0.9, box }], zones: [] }]));
    asked = [];
    expect(await live(viewer, cam)).toEqual({});
    expect(await live(other, cam)).toEqual({});
    expect(asked).toEqual([]);
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("INSERT INTO user_camera_grants (tenant_id, user_id, camera_id) SELECT tenant_id, id, $2 FROM tenant_users WHERE email = $1", [A.viewerEmail, cam]));
    expect(Object.keys(await live(viewer, cam, cam2, camB))).toEqual([cam]);
    expect(asked).toEqual([cam]);
    expect((await admin.get("/api/tenant/ai/live?cameras=nope")).statusCode).toBe(400);
  });

  it("removes the photo with its area", async () => {
    await admin.del(`/api/tenant/rules/${rule}`);
    expect((await admin.del(`/api/tenant/zones/${zone}`)).statusCode).toBe(200);
    expect((await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT 1 FROM zone_references WHERE zone_id = $1", [zone]))).rowCount).toBe(0);
  });
});
