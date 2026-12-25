/**
 * Add-on AI modules (PPE, hand hygiene): planned modules cannot be used, release needs a suitable
 * registered model and an evaluation report, plan features still apply, the AI service never gets
 * rules of an unreleased module, and the site survey + suitability check respect tenants and roles.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { parseResolution, suitability, type VideoFacts } from "../src/ai/modules.js";
import { Agent, createSuperAdmin, createTenant, makeApp, type TestCtx } from "./helpers.js";

const AI_TOKEN = "ai-service-token-ai-service-token-0123";
const SINK = [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]];
const DOOR = [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 1]];

let t: TestCtx;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
let adminA: Agent, viewerA: Agent, adminB: Agent, owner: Agent;
let sinkCam: string, yardCam: string, camB: string;
let sinkZone: string, doorZone: string;
let planId: string;
const dbContextFor = (tenantId: string) => ({ tenantId, userId: null, isPlatformAdmin: false });

async function insertCamera(tenantId: string, branchId: string, name: string, video: { res: string; fps: number; sub?: [number, number, number] }) {
  return t.db.tx(SYSTEM_CONTEXT, async (c) => {
    const id = (await c.query(
      `INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, host, port, rtsp_path, rtsp_sub_path, status, resolution, fps, video_codec)
       VALUES ($1, $2, $3, 'rtsp', 'direct', 'cam.example.com', 554, '/main', '/sub', 'online', $4, $5, 'H264') RETURNING id`,
      [tenantId, branchId, name, video.res, video.fps])).rows[0].id as string;
    if (video.sub) await c.query(
      "INSERT INTO camera_streams (tenant_id, camera_id, kind, gateway_path, codec, width, height, fps) VALUES ($1, $2, 'sub', $3, 'H264', $4, $5, $6)",
      [tenantId, id, `t/${tenantId}/c/${id}/sub-${randomUUID().slice(0, 4)}`, ...video.sub]);
    return id;
  });
}
const internal = (url: string) => t.app.inject({ method: "GET", url: `/api/internal/ai${url}`, headers: { authorization: `Bearer ${AI_TOKEN}` } });
const ppeRule = (over: Record<string, unknown> = {}) => ({ name: "Hairnet at line 1", detectionType: "ppe", params: { ppeItems: ["hairnet", "mask"] }, ...over });
const washRule = (over: Record<string, unknown> = {}) => ({
  name: "Wash before entering", detectionType: "hand_hygiene", zoneId: sinkZone, params: { minWashSec: 20, windowMin: 30, entryZoneId: doorZone }, ...over });

beforeAll(async () => {
  t = await makeApp({ env: { AI_SERVICE_TOKEN: AI_TOKEN } });
  A = await createTenant(t.db, "ModA");
  B = await createTenant(t.db, "ModB");
  await t.db.tx(SYSTEM_CONTEXT, async (c) => {
    // A is on Professional, which has no PPE / hygiene features.
    await c.query("UPDATE subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE code = 'professional'), camera_limit = 16 WHERE tenant_id = $1", [A.id]);
    planId = (await c.query(
      `INSERT INTO subscription_plans (code, name, camera_limit, price_monthly_paise, features, is_public)
       VALUES ($1, 'Hygiene pilot', 16, 0, '["ai_person_detection","ai_ppe","ai_hand_hygiene","email_alerts"]', false) RETURNING id`,
      [`hyg_${randomUUID().slice(0, 6)}`])).rows[0].id;
  });
  sinkCam = await insertCamera(A.id, A.branchId, "Sink 1", { res: "1920x1080", fps: 25, sub: [704, 576, 15] });
  yardCam = await insertCamera(A.id, A.branchId, "Truck yard", { res: "1280x720", fps: 12, sub: [352, 288, 6] });
  camB = await insertCamera(B.id, B.branchId, "B Line", { res: "1920x1080", fps: 25 });
  adminA = await new Agent(t.app).login(A.adminEmail);
  viewerA = await new Agent(t.app).login(A.viewerEmail);
  adminB = await new Agent(t.app).login(B.adminEmail);
  owner = await new Agent(t.app).login(await createSuperAdmin(t.db));
  sinkZone = (await adminA.post(`/api/tenant/cameras/${sinkCam}/zones`, { name: "Sink", polygon: SINK })).json().zone.id;
  doorZone = (await adminA.post(`/api/tenant/cameras/${sinkCam}/zones`, { name: "Door", polygon: DOOR })).json().zone.id;
});
afterAll(async () => {
  // ai_modules is shared by all test files: leave it planned.
  await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE ai_modules SET status = 'planned', released_at = NULL, released_by = NULL"));
  await t.app.close(); await t.db.close();
});

describe("suitability check (pure)", () => {
  const base: VideoFacts = { status: "online", width: 704, height: 576, fps: 15, codec: "H264", usesSubStream: true, role: "sink" };
  it("passes a well set-up sink camera, but still asks for a check by eye", () => {
    const s = suitability("hand_hygiene", base);
    expect(s.verdict).toBe("suitable");
    expect(s.checks.find((c) => c.id === "framing")?.ok).toBeNull();
  });
  it("fails low resolution, low frame rate, wrong placement or offline", () => {
    expect(suitability("hand_hygiene", { ...base, height: 288, width: 352 }).verdict).toBe("unsuitable");
    expect(suitability("hand_hygiene", { ...base, fps: 6 }).verdict).toBe("unsuitable");
    expect(suitability("hand_hygiene", { ...base, role: "overview" }).verdict).toBe("unsuitable");
  });
  it("an offline or never-checked camera is not called unsuitable", () => {
    expect(suitability("ppe", { ...base, role: "entry", status: "offline" }).verdict).toBe("check");
    expect(suitability("ppe", { ...base, role: "entry", status: "pending" }).checks.find((c) => c.id === "online")?.ok).toBeNull();
  });
  it("says unknown, not suitable, when video is not measured or the camera is not surveyed", () => {
    expect(suitability("ppe", { ...base, role: "entry", width: null, height: null }).verdict).toBe("unknown");
    expect(suitability("ppe", { ...base, role: null }).verdict).toBe("unknown");
  });
  it("parses resolutions", () => {
    expect(parseResolution("1280x720")).toEqual({ width: 1280, height: 720 });
    expect(parseResolution("704×576")).toEqual({ width: 704, height: 576 });
    expect(parseResolution("HD")).toBeNull();
  });
});

describe("site survey", () => {
  it("lists both modules as planned and not in the plan", async () => {
    const r = (await adminA.get("/api/tenant/ai/modules")).json();
    expect(r.modules.map((m: { code: string; status: string; inPlan: boolean }) => [m.code, m.status, m.inPlan]))
      .toEqual([["ppe", "planned", false], ["hand_hygiene", "planned", false]]);
    expect(r.cameras.map((c: { name: string }) => c.name).sort()).toEqual(["Sink 1", "Truck yard"]);
  });

  it("records where each camera points, and grades the measured sub-stream", async () => {
    expect((await adminA.put(`/api/tenant/cameras/${sinkCam}/placement`, { role: "sink", notes: "Sink by line 1" })).statusCode).toBe(200);
    expect((await adminA.put(`/api/tenant/cameras/${yardCam}/placement`, { role: "sink" })).statusCode).toBe(200);
    const cams = (await adminA.get("/api/tenant/ai/modules")).json().cameras;
    const verdict = (name: string, m: string) => cams.find((c: { name: string }) => c.name === name)
      .suitability.find((s: { module: string }) => s.module === m).verdict;
    expect(verdict("Sink 1", "hand_hygiene")).toBe("suitable");
    expect(verdict("Truck yard", "hand_hygiene")).toBe("unsuitable");   // 352×288 at 6 fps
    expect(verdict("Sink 1", "ppe")).toBe("unsuitable");                // a sink camera is not an entry
    expect(cams.find((c: { name: string }) => c.name === "Sink 1").video).toMatchObject({ width: 704, height: 576, usesSubStream: true });
  });

  it("rejects unknown roles and can clear a placement", async () => {
    expect((await adminA.put(`/api/tenant/cameras/${yardCam}/placement`, { role: "kitchen" })).statusCode).toBe(400);
    expect((await adminA.del(`/api/tenant/cameras/${yardCam}/placement`)).statusCode).toBe(200);
    const yard = (await adminA.get("/api/tenant/ai/modules")).json().cameras.find((c: { name: string }) => c.name === "Truck yard");
    expect(yard.role).toBeNull();
  });

  it("needs camera management and stays inside the tenant", async () => {
    expect((await viewerA.get("/api/tenant/ai/modules")).statusCode).toBe(403);
    expect((await viewerA.put(`/api/tenant/cameras/${sinkCam}/placement`, { role: "entry" })).statusCode).toBe(403);
    expect((await adminB.put(`/api/tenant/cameras/${sinkCam}/placement`, { role: "entry" })).statusCode).toBe(404);
    const bCams = (await adminB.get("/api/tenant/ai/modules")).json().cameras;
    expect(bCams.map((c: { id: string }) => c.id)).toEqual([camB]);
  });
});

describe("planned modules cannot be used", () => {
  it("shows the module rule types as not released", async () => {
    const types = (await adminA.get(`/api/tenant/cameras/${sinkCam}/ai`)).json().ruleTypes;
    expect(types.find((x: { type: string }) => x.type === "ppe")).toMatchObject({ module: true, released: false, allowed: false });
    expect(types.find((x: { type: string }) => x.type === "intrusion")).toMatchObject({ module: false, released: true, allowed: true });
  });

  it("refuses PPE and hand-hygiene rules while planned, even on a plan that includes them", async () => {
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE subscriptions SET plan_id = $2 WHERE tenant_id = $1", [A.id, planId]));
    for (const body of [ppeRule(), washRule()]) {
      const res = await adminA.post(`/api/tenant/cameras/${sinkCam}/rules`, body);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe("module_not_released");
    }
  });

  it("validates module rule settings", async () => {
    expect((await adminA.post(`/api/tenant/cameras/${sinkCam}/rules`, ppeRule({ params: {} }))).statusCode).toBe(400);
    expect((await adminA.post(`/api/tenant/cameras/${sinkCam}/rules`, washRule({ zoneId: null }))).statusCode).toBe(400);
    expect((await adminA.post(`/api/tenant/cameras/${sinkCam}/rules`, washRule({ params: { entryZoneId: sinkZone } }))).statusCode).toBe(400);
    expect((await adminA.post(`/api/tenant/cameras/${sinkCam}/rules`,
      { name: "x", detectionType: "person", params: { minWashSec: 20 } })).statusCode).toBe(400);
  });
});

describe("releasing a module", () => {
  let detModel: string, clsModel: string, actModel: string;

  beforeAll(async () => {
    const add = (name: string, task: string) => t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
      "INSERT INTO ai_models (name, version, task, licence, is_active) VALUES ($1, '0.1-test', $2, 'Apache-2.0', true) RETURNING id",
      [`${name}-${randomUUID().slice(0, 6)}`, task])).rows[0].id as string);
    detModel = await add("det", "detection");
    clsModel = await add("ppe-cls", "classification");
    actModel = await add("wash-act", "action_recognition");
  });

  it("is Super Admin only", async () => {
    expect((await adminA.patch("/api/platform/ai-modules/ppe", { status: "released", modelId: clsModel, evaluationReport: "docs/ai-evaluation.md#ppe" })).statusCode).toBe(403);
  });

  it("needs an active model of the right kind and an evaluation report", async () => {
    expect((await owner.patch("/api/platform/ai-modules/ppe", { status: "released", modelId: clsModel })).statusCode).toBe(400);
    const wrong = await owner.patch("/api/platform/ai-modules/ppe", { status: "released", modelId: detModel, evaluationReport: "docs/ai-evaluation.md#ppe" });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe("bad_model");
    expect((await owner.patch("/api/platform/ai-modules/hand_hygiene", { status: "released", modelId: clsModel, evaluationReport: "r" + "x".repeat(4) })).statusCode).toBe(400);
  });

  it("once released, plan features decide, and the AI service receives the rules", async () => {
    expect((await owner.patch("/api/platform/ai-modules/hand_hygiene", { status: "released", modelId: actModel, evaluationReport: "docs/ai-evaluation.md#hygiene" })).statusCode).toBe(200);
    const list = (await owner.get("/api/platform/ai-modules")).json().modules;
    expect(list.find((m: { code: string }) => m.code === "hand_hygiene")).toMatchObject({ status: "released", model_id: actModel });

    // Professional has no hand-hygiene feature: refused by plan.
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE code = 'professional') WHERE tenant_id = $1", [A.id]));
    const noPlan = await adminA.post(`/api/tenant/cameras/${sinkCam}/rules`, washRule());
    expect(noPlan.json().error.code).toBe("rule_type_not_in_plan");

    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE subscriptions SET plan_id = $2 WHERE tenant_id = $1", [A.id, planId]));
    const ok = await adminA.post(`/api/tenant/cameras/${sinkCam}/rules`, washRule());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().rule).toMatchObject({ detection_type: "hand_hygiene", params: { minWashSec: 20, windowMin: 30 } });
    // PPE is still planned.
    expect((await adminA.post(`/api/tenant/cameras/${sinkCam}/rules`, ppeRule())).json().error.code).toBe("module_not_released");

    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE cameras SET ai_enabled = true WHERE id = $1", [sinkCam]));
    const sent = (await internal("/assignments")).json().cameras.find((c: { id: string }) => c.id === sinkCam);
    expect(sent.rules.map((r: { detection_type?: string; type?: string }) => r.detection_type ?? r.type)).toContain("hand_hygiene");
  });

  it("withdrawing stops new rules and stops sending existing ones", async () => {
    expect((await owner.patch("/api/platform/ai-modules/hand_hygiene", { status: "planned" })).statusCode).toBe(200);
    expect((await adminA.post(`/api/tenant/cameras/${sinkCam}/rules`, washRule({ name: "Second" }))).json().error.code).toBe("module_not_released");
    const sent = (await internal("/assignments")).json().cameras.find((c: { id: string }) => c.id === sinkCam);
    expect(JSON.stringify(sent?.rules ?? [])).not.toContain("hand_hygiene");
  });
});

describe("hygiene_events isolation", () => {
  it("a tenant cannot read or write another tenant's events", async () => {
    const row = [A.id, sinkCam, new Date(Date.now() - 25_000).toISOString(), new Date().toISOString()];
    await t.db.tx(dbContextFor(A.id), (c) => c.query(
      "INSERT INTO hygiene_events (tenant_id, camera_id, started_at, ended_at, duration_sec, result) VALUES ($1, $2, $3, $4, 25, 'complete')", row));
    const seenByB = await t.db.tx(dbContextFor(B.id), (c) => c.query("SELECT count(*)::int AS n FROM hygiene_events"));
    expect(seenByB.rows[0].n).toBe(0);
    await expect(t.db.tx(dbContextFor(B.id), (c) => c.query(
      "INSERT INTO hygiene_events (tenant_id, camera_id, started_at, ended_at, duration_sec, result) VALUES ($1, $2, $3, $4, 25, 'complete')", row)))
      .rejects.toThrow(/row-level security/);
  });
});
