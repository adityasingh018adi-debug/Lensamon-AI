/** "Cameras stopped" alerts, rule accuracy and suggestions, clothing checks that must pass a test, and closer AI. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { suggest } from "../src/ai/accuracy.js";
import type { ClothingAi } from "../src/ai/clothing.js";
import { storeSnapshot } from "../src/alerts/service.js";
import { purgeTenant } from "../src/privacy/retention.js";
import { trainClothing } from "../src/workers/clothing.js";
import { lasted, watchOutages } from "../src/workers/outages.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

const TOKEN = "ai-service-token-ai-service-token-0123";
let t: TestCtx, A: Awaited<ReturnType<typeof createTenant>>, B: typeof A, admin: Agent, viewer: Agent, other: Agent, cams: string[], camB: string;
const sys = (q: string, p: unknown[] = []) => t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(q, p)).rows);
const t0 = new Date("2026-06-10T06:30:00Z");
const at = (min: number) => new Date(t0.getTime() + min * 60_000);
const watch = (min: number) => watchOutages(t.db, "https://app.test", { warn: (o) => { throw new Error(JSON.stringify(o)); } }, at(min));
const told = (user: string) => sys("SELECT channel, template, subject, body FROM notifications WHERE user_id = $1 AND template LIKE 'camera.%' ORDER BY created_at, channel", [user]);
const internal = (url: string) => t.app.inject({ method: "GET", url: `/api/internal/ai${url}`, headers: { authorization: `Bearer ${TOKEN}` } });
const mk = async (x: typeof A, name: string) => (await sys(`INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, host, port, rtsp_path, status, last_connected_at)
  VALUES ($1, $2, $3, 'rtsp', 'direct', 'c.example.com', 554, '/m', 'online', $4) RETURNING id`, [x.id, x.branchId, name, t0]))[0].id as string;

beforeAll(async () => {
  t = await makeApp({ env: { AI_SERVICE_TOKEN: TOKEN, AI_HIGH_MAX: "1" }, overrides: { detect: async () => [] } });
  A = await createTenant(t.db, "OnA"); B = await createTenant(t.db, "OnB");
  cams = [await mk(A, "Cam 1"), await mk(A, "Cam 2"), await mk(A, "Cam 3")]; camB = await mk(B, "B1");
  await sys("INSERT INTO user_camera_grants (tenant_id, user_id, camera_id) VALUES ($1, $2, $3)", [A.id, A.viewerId, cams[0]]);
  admin = await new Agent(t.app).login(A.adminEmail); viewer = await new Agent(t.app).login(A.viewerEmail); other = await new Agent(t.app).login(B.adminEmail);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("cameras stopped", () => {
  const down = (ids: string[]) => sys("UPDATE cameras SET status = 'offline' WHERE id = ANY($1)", [ids]);
  const up = (ids: string[], min: number) => sys("UPDATE cameras SET status = 'online', last_connected_at = $2 WHERE id = ANY($1)", [ids, at(min)]);

  it("waits the set minutes, then sends one message per person, not one per camera", async () => {
    expect(await watch(0)).toEqual({ stopped: 0, reminded: 0, back: 0 });
    await down(cams);
    expect((await watch(3)).stopped).toBe(0);
    expect((await watch(5)).stopped).toBe(1);
    expect((await watch(6)).stopped).toBe(0);
    const a = await told(A.adminId);
    expect(a.filter((n) => n.channel === "in_app")).toHaveLength(1);
    expect(a[0]!.subject).toContain("All 3 cameras stopped");
    expect(a[0]!.body).toContain("PC is on");
    const v = (await told(A.viewerId)).filter((n) => n.channel === "in_app");
    expect(v).toHaveLength(1);
    expect(v[0]!.subject).toContain("1 camera stopped");   // only the camera this person may see
    expect(v[0]!.body).not.toContain("Cam 2");
    expect(await told(B.adminId)).toHaveLength(0);
  });

  it("does not send again for a shaky line, reminds once, and says when it works again", async () => {
    await up(cams, 10); await watch(10);
    await down(cams); await watch(11);                       // back for a minute only
    expect((await sys("SELECT 1 FROM camera_outages WHERE tenant_id = $1", [A.id]))).toHaveLength(3);
    expect((await watch(66)).reminded).toBe(1);
    expect((await watch(200)).reminded).toBe(0);
    await up(cams, 205);
    expect((await watch(205)).back).toBe(0);
    expect((await watch(208)).back).toBe(1);
    const last = (await told(A.adminId)).filter((n) => n.channel === "in_app");
    expect(last.map((n) => n.template)).toEqual(["camera.stopped", "camera.still_stopped", "camera.back"]);
    expect(last[2]!.subject).toContain("All cameras work again");
    expect(last[2]!.body).toContain("3 h 25 min");
    expect((await watch(300)).back).toBe(0);
  });

  it("says when video works but AI stopped, and stays quiet for cameras that never worked", async () => {
    await sys("UPDATE cameras SET ai_enabled = true, ai_status = 'active', ai_last_seen_at = $2 WHERE id = $1", [cams[0], at(300)]);
    await sys("INSERT INTO ai_rules (tenant_id, camera_id, name, detection_type) VALUES ($1, $2, 'Person', 'person')", [A.id, cams[0]]);
    expect((await watch(304)).stopped).toBe(0);
    expect((await watch(306)).stopped).toBe(1);
    expect((await told(A.adminId)).at(-1)!.subject + (await told(A.adminId)).at(-2)!.subject).toContain("AI stopped checking 1 camera");
    await sys("UPDATE cameras SET ai_enabled = false WHERE id = $1", [cams[0]]);
    await watch(307); await watch(311);
    const fresh = await mk(A, "New"); await sys("UPDATE cameras SET status = 'offline', last_connected_at = NULL WHERE id = $1", [fresh]);
    expect((await watch(400)).stopped).toBe(0);
    await sys("UPDATE cameras SET deleted_at = now() WHERE id = $1", [fresh]);
  });

  it("can be changed or turned off by camera managers only, and lists past stops", async () => {
    expect((await viewer.put("/api/tenant/camera-health/alert", { active: false, afterMin: 5 })).statusCode).toBe(403);
    expect((await admin.put("/api/tenant/camera-health/alert", { active: true, afterMin: 4 })).statusCode).toBe(400);
    expect((await admin.put("/api/tenant/camera-health/alert", { active: false, afterMin: 10 })).statusCode).toBe(200);
    await down([cams[1]!]);
    expect((await watch(500)).stopped).toBe(0);
    await up([cams[1]!], 501); await watch(501); await watch(505);
    await sys("UPDATE camera_outages SET started_at = now() - interval '2 hours', ended_at = now() - interval '1 hour' WHERE tenant_id = $1", [A.id]);
    const h = (await admin.get("/api/tenant/camera-health")).json();
    expect(h.outageAlert).toMatchObject({ active: false, afterMin: 10, canChange: true });
    expect(h.outages.length).toBeGreaterThan(0);
    expect((await viewer.get("/api/tenant/camera-health")).json().outages.every((o: { names: string[] }) => o.names.every((n) => n === "Cam 1"))).toBe(true);
    expect((await other.get("/api/tenant/camera-health")).json().outages).toEqual([]);
  });

  it("writes durations in plain words", () => { expect([lasted(0.2), lasted(59), lasted(61)]).toEqual(["1 min", "59 min", "1 h 1 min"]); });
});

describe("accuracy and suggestions", () => {
  let rule: string;
  const alert = (v: string, conf: number, tenant = A.id, r = rule, cam = cams[0]) => sys(`INSERT INTO alerts (tenant_id, camera_id, rule_id, detection_type, priority, status, verification, title, first_seen_at, last_seen_at, max_confidence, dedup_key)
    VALUES ($1, $2, $3, 'person', 'medium', 'resolved', $4, 'x', now(), now(), $5, $6)`, [tenant, cam, r, v, conf, randomUUID()]);

  it("suggests nothing without enough marks, and never at the cost of many real events", () => {
    const r = { detection_type: "person", confidence_threshold: 0.5, min_duration_sec: 0, params: {} };
    const m = (real: boolean, confidence: number, n: number) => Array.from({ length: n }, () => ({ real, confidence }));
    expect(suggest(r, m(false, 0.55, 4))).toBeNull();
    expect(suggest(r, [...m(false, 0.55, 3), ...m(true, 0.9, 7)])).toBeNull();
    expect(suggest(r, [...m(false, 0.57, 6), ...m(true, 0.9, 4)])).toMatchObject({ field: "confidenceThreshold", to: 0.6, measured: { stops: 6, falseAlarms: 6, loses: 0, real: 4 } });
    // Real events look the same to AI: raising the limit would hide them, so it asks for a longer time instead.
    expect(suggest(r, [...m(false, 0.57, 6), ...m(true, 0.56, 4)])).toMatchObject({ field: "minDurationSec", to: 3, measured: null });
    expect(suggest({ ...r, detection_type: "area_check", params: { minChangedPct: 10 } }, m(false, 0.5, 6))).toMatchObject({ field: "minChangedPct", from: 10, to: 15 });
    expect(suggest({ ...r, detection_type: "ppe" }, m(false, 0.5, 9))).toBeNull();
  });

  it("counts marks, applies exactly the shown suggestion and then starts again", async () => {
    rule = (await sys("INSERT INTO ai_rules (tenant_id, camera_id, name, detection_type, confidence_threshold, updated_at) VALUES ($1, $2, 'Door', 'person', 0.5, now() - interval '5 days') RETURNING id", [A.id, cams[0]]))[0].id;
    for (let i = 0; i < 6; i++) await alert("false_positive", 0.56);
    for (let i = 0; i < 4; i++) await alert("confirmed", 0.9);
    await alert("unverified", 0.7);
    const d = (await admin.get("/api/tenant/ai/accuracy")).json();
    const r = d.rules.find((x: { id: string }) => x.id === rule);
    expect(r).toMatchObject({ alerts: 11, real: 4, wrong: 6, unmarked: 1, rightPct: 40, suggestion: { field: "confidenceThreshold", to: 0.6 } });
    expect(r.marked).toBeUndefined();
    expect((await viewer.get("/api/tenant/ai/accuracy")).statusCode).toBe(403);
    expect((await other.get("/api/tenant/ai/accuracy")).json().rules).toEqual([]);
    expect((await other.post(`/api/tenant/rules/${rule}/suggestion`, { field: "confidenceThreshold", to: 0.6 })).statusCode).toBe(409);
    expect((await admin.post(`/api/tenant/rules/${rule}/suggestion`, { field: "confidenceThreshold", to: 0.8 })).statusCode).toBe(409);
    expect((await admin.post(`/api/tenant/rules/${rule}/suggestion`, { field: "confidenceThreshold", to: 0.6 })).statusCode).toBe(200);
    expect(Number((await sys("SELECT confidence_threshold FROM ai_rules WHERE id = $1", [rule]))[0].confidence_threshold)).toBe(0.6);
    expect((await admin.get("/api/tenant/ai/accuracy")).json().rules.find((x: { id: string }) => x.id === rule).suggestion).toBeNull();
  });
});

describe("clothing checks", () => {
  const T = "/api/tenant/training";
  const ai = (over: Partial<ClothingAi> = {}, passed = true): ClothingAi => ({
    features: async () => ({ model: "m1", features: Buffer.alloc(3 * 768 * 2, 1) }),
    train: async (d) => Object.fromEntries(Object.entries(d.items).map(([k, v]) => { const n = (x: string) => v!.filter((m) => m === x).length;
      return [k, n("yes") < 100 || n("no") < 100 ? { error: "too_few" } : { with: n("yes"), without: n("no"), caughtPct: 91, falseAlarmPct: 5, passed, weights: { w: "AAAA", b: 0, limit: 1 } }]; })), ...over });
  const run = (x: ClothingAi | null = ai()) => trainClothing({ db: t.db, objects: null, ai: x, log: { warn: () => {} } });
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(300, 1)]);
  const rulesOf = async (cam: string) => (await internal("/assignments")).json().cameras.find((x: { id: string }) => x.id === cam)?.rules.filter((r: { type: string }) => r.type === "ppe") ?? [];

  it("cannot be tested or turned on before there are photos and a passed test", async () => {
    expect((await admin.post(`${T}/test`, {})).json().error.code).toBe("too_few_photos");
    expect((await admin.put(`${T}/checks/head`, { cameraIds: [cams[0]] })).json().error.code).toBe("test_not_passed");
    expect((await admin.post(`/api/tenant/cameras/${cams[0]}/rules`, { name: "x", detectionType: "ppe", params: { ppeItems: ["head"] } })).json().error.code).toBe("module_not_released");
    expect((await viewer.post(`${T}/test`, {})).statusCode).toBe(403);
  });

  it("reads the marked photos, and turns on only what passed", async () => {
    await sys("INSERT INTO training_settings (tenant_id, is_active, start_time, end_time, every_min) VALUES ($1, false, '09:00', '23:00', 10)", [A.id]);
    await t.db.tx({ tenantId: A.id, userId: null, isPlatformAdmin: false }, async (c) => {
      for (let i = 0; i < 200; i++) {
        const key = await storeSnapshot(c, A.id, cams[0]!, jpeg, 180, null, "training");
        const on = i < 100;
        await c.query(`INSERT INTO training_samples (tenant_id, camera_id, media_key, taken_at, person_px, cap, hairnet, mask, gloves, uniform, shoes, labelled_at)
          VALUES ($1, $2, $3, $4, 300, $5, $6, 'no', 'no', 'yes', 'yes', now())`, [A.id, cams[0], key, at(i * 7), on && i % 2 ? "yes" : "no", on && !(i % 2) ? "yes" : "no"]);
      }
    });
    const before = (await admin.get(T)).json().checks.find((x: { item: string }) => x.item === "head");
    expect(before).toMatchObject({ with: 100, without: 100, test: null, cameraIds: [] });   // cap and hairnet count together
    expect((await admin.post(`${T}/test`, {})).statusCode).toBe(200);
    expect(await run(null)).toEqual({ photos: 0, tested: 0 });
    expect(await run(ai({}, false))).toEqual({ photos: 200, tested: 1 });
    let d = (await admin.get(T)).json();
    expect(d.settings).toMatchObject({ test_requested_at: null, test_error: null });
    expect(d.checks.find((x: { item: string }) => x.item === "head").test).toMatchObject({ passed: false, caught_pct: 91, false_alarm_pct: 5 });
    expect((await admin.put(`${T}/checks/head`, { cameraIds: [cams[0]] })).json().error.code).toBe("test_not_passed");

    await admin.post(`${T}/test`, {});
    expect(await run()).toEqual({ photos: 0, tested: 1 });                                   // photos are read once
    expect((await admin.put(`${T}/checks/head`, { cameraIds: [camB] })).statusCode).toBe(404);
    expect((await admin.put(`${T}/checks/uniform`, { cameraIds: [cams[0]] })).statusCode).toBe(409);
    expect((await admin.put(`${T}/checks/head`, { cameraIds: [cams[0], cams[1]] })).statusCode).toBe(200);
    expect((await admin.put(`${T}/checks/head`, { cameraIds: [cams[0]] })).statusCode).toBe(200);
    d = (await admin.get(T)).json();
    expect(d.checks.find((x: { item: string }) => x.item === "head").cameraIds).toEqual([cams[0]]);
    expect(JSON.stringify(d)).not.toContain("weights");
  });

  it("sends the AI service only this company's passed checks, and accepts their alerts", async () => {
    const r = await rulesOf(cams[0]!);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ params: { ppeItems: ["head"] }, clothing: { head: { w: "AAAA" } } });
    expect(await rulesOf(cams[1]!)).toEqual([]);
    const ev = () => t.app.inject({ method: "POST", url: "/api/internal/ai/events", headers: { authorization: `Bearer ${TOKEN}` }, payload: { eventId: randomUUID(), cameraId: cams[0], ruleId: r[0].id,
      detectionType: "ppe", label: "head", confidence: 0.9, message: "No cap or hairnet seen on a person", frameTs: new Date().toISOString() } });
    expect((await ev()).json()).toMatchObject({ newAlert: true });
    await sys("UPDATE clothing_models SET passed = false WHERE tenant_id = $1", [A.id]);
    expect(await rulesOf(cams[0]!)).toEqual([]);
    expect((await ev()).statusCode).toBe(409);
    await sys("UPDATE clothing_models SET passed = true WHERE tenant_id = $1", [A.id]);
  });

  it("explains a failed test, and deleting the photos deletes what was learned", async () => {
    await admin.post(`${T}/test`, {});
    await run(ai({ train: async () => ({ head: { error: "same_time" } }) }));
    expect((await admin.get(T)).json().settings.test_error).toContain("5 different hours");
    await admin.post(`${T}/test`, {});
    await run(ai({ train: async () => { throw new Error("down"); } }));
    expect((await admin.get(T)).json().settings.test_requested_at).not.toBeNull();             // tries again
    expect((await admin.del(T)).json().deleted).toBe(200);
    expect(await sys("SELECT 1 FROM clothing_models WHERE tenant_id = $1", [A.id])).toEqual([]);
    expect(await rulesOf(cams[0]!)).toEqual([]);
    expect((await sys("SELECT is_enabled FROM ai_rules WHERE tenant_id = $1 AND detection_type = 'ppe'", [A.id])).every((r) => !r.is_enabled)).toBe(true);
  });
});

describe("closer AI and the live flow", () => {
  it("is limited for the whole server", async () => {
    const q = (a: Agent, cam: string, quality: string) => a.put(`/api/tenant/cameras/${cam}/ai/quality`, { quality });
    expect((await q(viewer, cams[0]!, "high")).statusCode).toBe(403);
    expect((await q(other, cams[0]!, "high")).statusCode).toBe(404);
    expect((await q(admin, cams[0]!, "high")).statusCode).toBe(200);
    expect((await q(other, camB, "high")).json().error.code).toBe("high_limit");
    expect((await internal("/assignments")).json().cameras.find((x: { id: string }) => x.id === cams[0]).quality).toBe("high");
    expect((await q(admin, cams[0]!, "standard")).statusCode).toBe(200);
    expect((await q(other, camB, "high")).statusCode).toBe(200);
  });
  it("shows real numbers for this company only", async () => {
    expect((await admin.get("/api/tenant/ai/flow")).json()).toMatchObject({ cameras: 3, cameras_online: 3, devices: 0, ai_working: 0, phones: 0 });
    expect((await other.get("/api/tenant/ai/flow")).json()).toMatchObject({ cameras: 1 });
    expect((await viewer.get("/api/tenant/ai/flow")).statusCode).toBe(403);
  });
  it("a company purge removes it all", async () => {
    await t.db.tx(SYSTEM_CONTEXT, (c) => purgeTenant(c, A.id));
    for (const x of ["camera_outages", "outage_settings", "clothing_models", "training_settings"]) expect(await sys(`SELECT 1 FROM ${x} WHERE tenant_id = $1`, [A.id])).toEqual([]);
  });
});
