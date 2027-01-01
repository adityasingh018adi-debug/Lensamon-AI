/** Evidence clips, picture quality, honest capability status, and the camera's own picture settings. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { capability, type CapInput } from "../src/ai/capability.js";
import { giveUpClips, parseRange } from "../src/alerts/clips.js";
import { cameraImaging, type ImagingInput } from "../src/cameras/imaging.js";
import { measureQuality, type Quality } from "../src/cameras/quality.js";
import { pruneAiData } from "../src/workers/notifications.js";
import { purgeTenant } from "../src/privacy/retention.js";
import { sha256 } from "../src/security/tokens.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

const TOKEN = "ai-service-token-ai-service-token-0123", EDGE = "lmedge_monitoring-test-token";
let t: TestCtx, A: Awaited<ReturnType<typeof createTenant>>, B: typeof A, admin: Agent, viewer: Agent, other: Agent, cam: string, cam2: string, camB: string, rule: string, edge: string;
const sys = (q: string, p: unknown[] = []) => t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(q, p)).rows);
const auth = { authorization: `Bearer ${TOKEN}` };
const ai = (method: "GET" | "POST", url: string, payload?: object | Buffer, headers: object = {}) => t.app.inject({ method, url: `/api/internal/ai${url}`, headers: { ...auth, ...headers }, payload });
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(3000, 7)]);
const upload = (id: string, body = mp4) => ai("POST", `/clips/${id}?startedAt=${Date.now() / 1000 - 10}&seconds=10.02`, body, { "content-type": "video/mp4" });
const event = (over: object = {}) => ai("POST", "/events", { eventId: randomUUID(), cameraId: cam, ruleId: rule, detectionType: "intrusion", label: "person", confidence: 0.91, message: "Person in the store", frameTs: new Date().toISOString(), ...over });
const good: Quality = { width: 704, height: 576, brightness: 120, dark: 0.02, bright: 0.01, sharpness: 250, contrast: 50, mono: false, frameShare: 1, personPx: 260, issues: [] };
const status = (q: Partial<Quality> | null = {}, id = cam) => ai("POST", "/status", { cameras: [{ id, status: "active", fps: 2, inferenceMs: 50, quality: q && { ...good, ...q } }] });
const page = async (who = admin) => (await who.get("/api/tenant/monitoring")).json();
const cap = async (key: string) => (await page()).cameras.find((c: { id: string }) => c.id === cam).capabilities.find((k: { key: string }) => k.key === key);
const mk = async (x: typeof A, name: string) => (await sys(`INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, host, port, rtsp_path, status, resolution, last_connected_at)
  VALUES ($1, $2, $3, 'rtsp', 'direct', 'c.example.com', 554, '/m', 'online', '1920x1080', now()) RETURNING id`, [x.id, x.branchId, name]))[0].id as string;

beforeAll(async () => {
  t = await makeApp({ env: { AI_SERVICE_TOKEN: TOKEN } });
  A = await createTenant(t.db, "MonA"); B = await createTenant(t.db, "MonB");
  await sys("UPDATE subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE code = 'professional') WHERE tenant_id = $1", [A.id]);
  cam = await mk(A, "Cook line"); cam2 = await mk(A, "Store"); camB = await mk(B, "Secret B");
  await sys("UPDATE cameras SET ai_enabled = true WHERE id = ANY($1)", [[cam, camB]]);
  const zone = (await sys("INSERT INTO detection_zones (tenant_id, camera_id, name, polygon) VALUES ($1, $2, 'Store', '[[0,0],[1,0],[1,1]]') RETURNING id", [A.id, cam]))[0].id;
  rule = (await sys("INSERT INTO ai_rules (tenant_id, camera_id, name, detection_type, zone_id) VALUES ($1, $2, 'No entry', 'intrusion', $3) RETURNING id", [A.id, cam, zone]))[0].id;
  await sys("INSERT INTO user_camera_grants (tenant_id, user_id, camera_id) VALUES ($1, $2, $3)", [A.id, A.viewerId, cam2]);
  edge = (await sys("INSERT INTO edge_devices (tenant_id, branch_id, name, status, token_hash, last_seen_at, agent_version) VALUES ($1, $2, 'PC', 'active', $3, now(), '1.0.0') RETURNING id", [A.id, A.branchId, sha256(EDGE)]))[0].id;
  admin = await new Agent(t.app).login(A.adminEmail); viewer = await new Agent(t.app).login(A.viewerEmail); other = await new Agent(t.app).login(B.adminEmail);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("evidence clips", () => {
  let alertId: string, clipId: string, eventId: string;
  it("asks for one clip per new alert, and the same one when the event is sent again", async () => {
    expect((await ai("GET", "/assignments")).json().cameras.find((c: { id: string }) => c.id === cam).clips).toBe(true);
    eventId = randomUUID();
    const r = (await event({ eventId })).json();
    expect(r).toMatchObject({ newAlert: true, duplicate: false });
    ({ alertId, clipId } = r);
    expect(clipId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await event({ eventId })).json()).toMatchObject({ duplicate: true, clipId });
    expect((await event()).json()).toMatchObject({ newAlert: false, clipId: null });   // joins the open alert
    expect((await admin.get(`/api/tenant/alerts/${alertId}`)).json().alert.clip).toMatchObject({ id: clipId, status: "waiting" });
  });

  it("stores the clip with the alert's own customer, location and camera", async () => {
    expect((await upload(clipId, Buffer.alloc(3000))).statusCode).toBe(400);
    expect((await t.app.inject({ method: "POST", url: `/api/internal/ai/clips/${clipId}?startedAt=1800000000&seconds=10`, headers: { "content-type": "video/mp4" }, payload: mp4 })).statusCode).toBe(401);
    expect((await upload(randomUUID())).statusCode).toBe(404);
    expect((await upload(clipId)).statusCode).toBe(200);
    expect((await upload(clipId)).statusCode).toBe(200);                                 // sent twice: kept once
    const [k] = await sys("SELECT k.*, al.tenant_id AS at, al.camera_id AS ac, al.branch_id AS ab, m.tenant_id AS mt, m.camera_id AS mc, m.expires_at - m.created_at AS keep FROM event_clips k JOIN alerts al ON al.id = k.alert_id JOIN media_objects m ON m.key = k.media_key WHERE k.id = $1", [clipId]);
    expect(k).toMatchObject({ tenant_id: A.id, at: A.id, mt: A.id, camera_id: cam, ac: cam, mc: cam, branch_id: A.branchId, ab: A.branchId, detection_type: "intrusion", label: "person", status: "ready", seconds: 10.02, confidence: 0.91 });
    expect(k.keep.days).toBe(1);                                                          // deleted after a day unless changed
    expect(await sys("SELECT 1 FROM media_objects WHERE kind = 'clip' AND tenant_id = $1", [A.id])).toHaveLength(1);
  });

  it("plays with ranges for people who may see the camera, and nobody else", async () => {
    const url = `/api/tenant/clips/${clipId}/video`;
    const all = await admin.get(url);
    expect(all.statusCode).toBe(200);
    expect(all.headers["content-type"]).toBe("video/mp4");
    expect(all.rawPayload.equals(mp4)).toBe(true);
    const part = await t.app.inject({ method: "GET", url, headers: { cookie: admin.cookie!, range: "bytes=4-11" } });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe("ftypisom");
    expect(part.headers["content-range"]).toBe(`bytes 4-11/${mp4.length}`);
    expect((await t.app.inject({ method: "GET", url, headers: { cookie: admin.cookie!, range: "bytes=99999-" } })).statusCode).toBe(416);
    expect((await viewer.get(url)).statusCode).toBe(404);                                // camera not given to this person
    expect((await other.get(url)).statusCode).toBe(404);                                 // another company
    expect((await admin.get(`${url}?download=1`)).headers["content-disposition"]).toContain("attachment");
    expect((await sys("SELECT action FROM audit_logs WHERE target_id = $1 AND action LIKE 'evidence.%' ORDER BY created_at", [alertId])).map((r) => r.action)).toEqual(["evidence.clip_viewed", "evidence.clip_downloaded"]);
  });

  it("says why a clip is missing, and gives up when the AI service restarted", async () => {
    await sys("UPDATE alerts SET status = 'resolved' WHERE id = $1", [alertId]);
    const a = (await event()).json();
    await ai("POST", `/clips/${a.clipId}/failed`, { reason: "Too little video around this moment" });
    expect((await admin.get(`/api/tenant/alerts/${a.alertId}`)).json().alert.clip).toMatchObject({ status: "failed", reason: "Too little video around this moment" });
    await sys("UPDATE alerts SET status = 'resolved' WHERE id = $1", [a.alertId]);
    const b = (await event()).json();
    expect(await giveUpClips(t.db)).toBe(0);
    await sys("UPDATE event_clips SET created_at = now() - interval '6 minutes' WHERE id = $1", [b.clipId]);
    expect(await giveUpClips(t.db)).toBe(1);
  });

  it("can be kept longer or turned off by camera managers, and expires", async () => {
    expect((await viewer.put("/api/tenant/evidence-settings", { on: true, days: 7 })).statusCode).toBe(403);
    expect((await admin.put("/api/tenant/evidence-settings", { on: true, days: 5 })).statusCode).toBe(400);
    expect((await admin.put("/api/tenant/evidence-settings", { on: false, days: 7 })).statusCode).toBe(200);
    expect((await sys("SELECT expires_at - created_at AS keep FROM media_objects WHERE kind = 'clip' AND tenant_id = $1", [A.id]))[0].keep.days).toBe(7);
    expect((await ai("GET", "/assignments")).json().cameras.find((c: { id: string }) => c.id === cam).clips).toBe(false);
    await sys("UPDATE alerts SET status = 'resolved' WHERE tenant_id = $1", [A.id]);
    expect((await event()).json()).toMatchObject({ newAlert: true, clipId: null });
    await admin.put("/api/tenant/evidence-settings", { on: true, days: 1 });
    await sys("UPDATE media_objects SET expires_at = now() - interval '1 minute' WHERE kind = 'clip' AND tenant_id = $1", [A.id]);
    await pruneAiData(t.db, 90);
    expect((await admin.get(`/api/tenant/alerts/${alertId}`)).json().alert.clip.status).toBe("deleted");
    expect((await admin.get(`/api/tenant/clips/${clipId}/video`)).statusCode).toBe(404);
  });

  it("reads ranges like browsers send them", () => {
    expect([parseRange("bytes=0-", 10), parseRange("bytes=-3", 10), parseRange("bytes=2-99", 10), parseRange("bytes=10-", 10), parseRange("x", 10), parseRange(undefined, 10)])
      .toEqual([{ start: 0, end: 9 }, { start: 7, end: 9 }, { start: 2, end: 9 }, false, null, null]);
  });
});

describe("monitoring", () => {
  it("counts honestly and shows each person only their cameras", async () => {
    await status();
    const p = await page();
    expect(p.totals).toMatchObject({ cameras: 2, connected: 2, processing: 1, detectionOn: 1, offline: 0, poorQuality: 0, attention: 0, violations: 1 });
    expect(JSON.stringify(p)).not.toContain("Secret B");
    expect(JSON.stringify(p)).not.toContain("c.example.com");
    const v = await page(viewer);
    expect(v.cameras.map((c: { name: string }) => c.name)).toEqual(["Store"]);
    expect(v.totals.violations).toBe(0);
    expect((await viewer.get(`/api/tenant/monitoring/cameras/${cam}`)).statusCode).toBe(404);
    expect((await other.get(`/api/tenant/monitoring/cameras/${cam}`)).statusCode).toBe(404);
  });

  it("counts a camera that still sends video as connected", async () => {
    await sys("UPDATE cameras SET status = 'unstable' WHERE id = $1", [cam2]);
    await sys("UPDATE cameras SET status = 'not_configured' WHERE id = $1", [cam]);
    expect((await page()).totals).toMatchObject({ connected: 2, offline: 0, poorQuality: 1 });
    await sys("UPDATE cameras SET status = 'offline' WHERE id = $1", [cam2]);
    expect((await page()).totals).toMatchObject({ connected: 1, offline: 1, attention: 1 });
    await sys("UPDATE cameras SET status = 'online' WHERE id = ANY($1)", [[cam, cam2]]);
  });

  it("names picture problems and remembers since when", async () => {
    await status({ issues: ["dark"], brightness: 20 });
    const since = (await sys("SELECT problem_since FROM camera_quality WHERE camera_id = $1", [cam]))[0].problem_since;
    await status({ issues: ["dark", "blurry"], personPx: null });
    const p = await page(), c = p.cameras.find((x: { id: string }) => x.id === cam);
    expect(p.totals).toMatchObject({ poorQuality: 1, attention: 1 });
    expect(c.quality).toMatchObject({ problems: ["dark", "blurry"], personPx: 260 });
    expect(new Date(c.quality.since).getTime()).toBe(since.getTime());
    expect(c.attention).toEqual(["picture", "detection"]);
    await status();
    expect((await page()).cameras.find((x: { id: string }) => x.id === cam).quality).toMatchObject({ problems: [], since: null });
  });

  it("says active only after a person confirmed it on this camera", async () => {
    expect(await cap("restricted")).toMatchObject({ status: "testing_required", running: true });
    expect(await cap("head")).toMatchObject({ status: "model_unavailable", running: false });
    expect(await cap("handwashing")).toMatchObject({ status: "model_unavailable" });
    const test = (detection: string, correct: boolean, who = admin, id = cam) => who.post(`/api/tenant/monitoring/cameras/${id}/tests`, { detection, correct });
    expect((await test("handwashing", true)).statusCode).toBe(409);                       // no model: cannot be "confirmed"
    expect((await test("people", true)).json().error.code).toBe("no_rule");
    expect((await test("restricted", true, admin, cam2)).json().error.code).toBe("ai_not_running");
    expect((await test("restricted", true, viewer, cam2)).statusCode).toBe(403);
    expect((await test("restricted", true, other)).statusCode).toBe(404);
    expect((await test("restricted", true)).json().camera.capabilities.find((k: { key: string }) => k.key === "restricted").status).toBe("active");
    await test("restricted", false);
    expect((await cap("restricted")).status).toBe("needs_calibration");
    await test("restricted", true);
    await sys("UPDATE detection_zones SET polygon = '[[0,0],[0.5,0],[1,1]]', updated_at = now() WHERE camera_id = $1", [cam]);
    expect((await cap("restricted")).status).toBe("testing_required");                    // the area changed after the test
    await test("restricted", true);
    await sys("UPDATE ai_rules SET is_enabled = false WHERE id = $1", [rule]);
    expect((await cap("restricted")).status).toBe("supported");
    await sys("UPDATE ai_rules SET is_enabled = true WHERE id = $1", [rule]);
  });

  it("measures cameras without AI from one photo, and keeps no photo", async () => {
    const before = await sys("SELECT count(*) AS n FROM media_objects");
    const d = { db: t.db, gateway: { enabled: true, getPath: async () => ({ online: true }) } as never, objects: null, grab: async () => Buffer.from("x"), log: { info() {}, warn() {} }, rtspUrl: "rtsp://x", user: "u", password: "p",
      judge: async () => ({ ...good, height: 300, issues: ["overexposed"] as never, frameShare: null, personPx: null }) };
    await sys("UPDATE camera_quality SET tried_at = now()");
    expect((await measureQuality(d, 50)).measured).toBeGreaterThan(0);
    expect((await measureQuality(d, 50))).toEqual({ measured: 0, failed: 0 });
    expect((await page()).cameras.find((x: { id: string }) => x.id === cam2).quality).toMatchObject({ source: "photo", problems: ["overexposed"] });
    expect(await sys("SELECT count(*) AS n FROM media_objects")).toEqual(before);
  });
});

describe("capability rules", () => {
  const base: CapInput = { online: true, aiOn: true, aiRunning: true, quality: { issues: [], height: 576, personPx: 300, night: false }, placement: null, taught: { head: { passed: true, caughtPct: 91 } }, marked: 0,
    rules: [{ type: "ppe", items: ["head"], enabled: true, zoneAt: null, reference: false }], tests: { head: { correct: true, at: new Date() } }, marks: {} };
  const q = base.quality!;
  it.each([
    ["confirmed and running", {}, "active"],
    ["no model passed", { taught: { head: { passed: false, caughtPct: 60 } } }, "model_unavailable"],
    ["people too small", { quality: { ...q, personPx: 90 } }, "insufficient_visibility"],
    ["night picture without colour", { quality: { ...q, night: true } }, "insufficient_visibility"],
    ["blurred", { quality: { ...q, issues: ["blurry"] } }, "insufficient_visibility"],
    ["very low stream", { quality: { ...q, height: 240 } }, "insufficient_visibility"],
    ["camera looks at a sink", { placement: "sink" }, "insufficient_visibility"],
    ["camera turned", { quality: { ...q, issues: ["moved"] } }, "needs_calibration"],
    ["mostly false alarms", { marks: { head: { real: 3, wrong: 9 } } }, "needs_calibration"],
    ["old test", { tests: { head: { correct: true, at: new Date(Date.now() - 100 * 86_400_000) } } }, "testing_required"],
    ["no test but well marked alerts", { tests: {}, marks: { head: { real: 11, wrong: 1 } } }, "active"],
    ["quality unknown", { quality: null }, "testing_required"],
    ["AI off", { aiOn: false, aiRunning: false }, "supported"],
  ])("%s", (_n, over, want) => { const r = capability("head", { ...base, ...over } as CapInput); expect(r.status).toBe(want); expect(r.reason.length).toBeGreaterThan(10); });
  it("keeps counting people in a picture where clothes cannot be judged", () => {
    expect(capability("people", { ...base, quality: { ...q, personPx: 90 }, rules: [{ type: "person", items: [], enabled: true, zoneAt: null, reference: false }], tests: { people: { correct: true, at: new Date() } } }).status).toBe("active");
  });
});

describe("picture settings inside the camera", () => {
  let srv: http.Server, port = 0, reject = false, values: Record<string, { brightness: number; wdr: string }>, sets: string[] = [], calls = 0;
  const channels = [1, 2, 3];
  beforeAll(async () => {
    values = Object.fromEntries(channels.map((n) => [`src${n}`, { brightness: 50, wdr: "OFF" }]));
    srv = http.createServer((req, res) => {
      let body = ""; req.on("data", (d) => (body += d)); req.on("end", () => {
        calls++;
        const ok = (x: string) => res.end(`<?xml version="1.0"?><s:Envelope xmlns:s="x" xmlns:tt="t" xmlns:trt="m" xmlns:timg="i"><s:Body>${x}</s:Body></s:Envelope>`);
        if (body.includes("GetSystemDateAndTime")) return ok("<r/>");
        if (reject) { res.statusCode = 401; return res.end(); }
        const base = `http://10.0.0.9:${port}/onvif/`, src = /VideoSourceToken>(\w+)</.exec(body)?.[1] ?? "";
        if (body.includes("GetCapabilities")) return ok(`<tt:Media><tt:XAddr>${base}media</tt:XAddr></tt:Media><tt:Extension/><tt:Imaging><tt:XAddr>${base}imaging</tt:XAddr></tt:Imaging>`);
        if (body.includes("GetProfiles")) return ok(`<trt:GetProfilesResponse>${channels.flatMap((n) => [0, 1].map((s) => `<trt:Profiles token="p${n}${s}"><tt:VideoSourceConfiguration><tt:SourceToken>src${n}</tt:SourceToken></tt:VideoSourceConfiguration></trt:Profiles>`)).join("")}</trt:GetProfilesResponse>`);
        if (body.includes("GetStreamUri")) { const m = /ProfileToken>p(\d)(\d)</.exec(body)!; return ok(`<trt:MediaUri><tt:Uri>rtsp://10.0.0.9:554/cam/realmonitor?channel=${m[1]}&amp;subtype=${m[2]}&amp;unicast=true</tt:Uri></trt:MediaUri>`); }
        if (body.includes("GetImagingSettings")) return ok(`<timg:ImagingSettings><tt:Brightness>${values[src]!.brightness}</tt:Brightness><tt:WideDynamicRange><tt:Mode>${values[src]!.wdr}</tt:Mode></tt:WideDynamicRange></timg:ImagingSettings>`);
        if (body.includes("GetOptions")) return ok("<timg:ImagingOptions><tt:Brightness><tt:Min>0</tt:Min><tt:Max>100</tt:Max></tt:Brightness><tt:WideDynamicRange><tt:Mode>ON</tt:Mode><tt:Mode>OFF</tt:Mode></tt:WideDynamicRange></timg:ImagingOptions>");
        if (body.includes("SetImagingSettings")) { sets.push(src); const b = /Brightness>([\d.]+)</.exec(body), w = /Mode>(\w+)</.exec(body); if (b) values[src]!.brightness = Number(b[1]); if (w) values[src]!.wdr = w[1]!; return ok("<timg:SetImagingSettingsResponse/>"); }
        res.statusCode = 400; res.end();
      });
    }).listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    port = (srv.address() as AddressInfo).port;
  });
  afterAll(() => srv.close());
  const input = (over: Partial<ImagingInput> = {}): ImagingInput => ({ protocol: "nvr_channel", host: "127.0.0.1", onvifPort: port, path: "/cam/realmonitor?channel=3&subtype=0", subPath: null, username: "u", password: "p", ...over });
  const run = (c: Parameters<typeof cameraImaging>[1], over = {}) => cameraImaging(input(over), c, { allowPrivate: true });

  it("changes only the right channel of a recorder, inside the camera's own range", async () => {
    expect(await run(null)).toMatchObject({ ok: true, before: { brightness: 50, wdr: "OFF" }, after: null, options: { brightness: { min: 0, max: 100 }, wdr: ["ON", "OFF"] } });
    expect(await run({ brightness: 60, wdr: "ON" })).toMatchObject({ ok: true, before: { brightness: 50 }, after: { brightness: 60, wdr: "ON" } });
    expect(sets).toEqual(["src3"]);
    expect(values.src1).toEqual({ brightness: 50, wdr: "OFF" });
    expect(await run({ brightness: 400 })).toMatchObject({ ok: false, code: "out_of_range" });
    expect(await run({ irCut: "ON" })).toMatchObject({ ok: false, code: "out_of_range" });
    expect(await run({ brightness: 10 }, { path: "/other" })).toMatchObject({ ok: false, code: "not_found" });   // never guesses
    expect(sets).toHaveLength(1);
  });
  it("stops at the first rejected login", async () => {
    reject = true; calls = 0;
    expect(await run(null)).toMatchObject({ ok: false, code: "auth_failed" });
    expect(calls).toBeLessThanOrEqual(3);
    reject = false;
  });

  const edgeApi = (method: "GET" | "POST", url: string, payload?: object, version = "1.1.0") => t.app.inject({ method, url: `/api/edge/v1${url}`, headers: { authorization: `Bearer ${EDGE}`, "x-agent-version": version }, payload });
  it("goes through the site's own Edge computer, once, and pauses after a rejected login", async () => {
    const url = `/api/tenant/cameras/${cam2}/controls`;
    await sys("UPDATE cameras SET connection_mode = 'edge', edge_device_id = $2, host = '192.168.1.47' WHERE id = $1", [cam2, edge]);
    expect((await admin.post(url, { change: null })).json().error.code).toBe("agent_too_old");
    await sys("UPDATE edge_devices SET agent_version = '1.1.0', last_seen_at = now() WHERE id = $1", [edge]);
    expect((await viewer.post(url, { change: null })).statusCode).toBe(403);
    expect((await other.post(url, { change: null })).statusCode).toBe(404);
    expect((await admin.post(url, { change: { brightness: 60 } })).json().error.code).toBe("read_first");
    const id = (await admin.post(url, { change: null })).json().command.id;
    expect((await edgeApi("GET", "/demand", undefined, "1.0.0")).json().commands).toEqual([]);
    expect((await edgeApi("GET", "/demand")).json().commands).toEqual([{ id, cameraId: cam2, change: null }]);
    expect((await edgeApi("GET", "/demand")).json().commands).toEqual([]);
    expect((await edgeApi("POST", `/commands/${randomUUID()}`, { ok: false, code: "refused", message: "x" })).statusCode).toBe(404);
    expect((await edgeApi("POST", `/commands/${id}`, { ok: true, before: { brightness: 50 }, after: null, options: { brightness: { min: 0, max: 100 } } })).statusCode).toBe(200);
    expect((await admin.get(`${url}/${id}`)).json().command).toMatchObject({ status: "done", before: { brightness: 50 } });
    const second = (await admin.post(url, { change: { brightness: 60 } })).json().command.id;
    await edgeApi("GET", "/demand");
    await edgeApi("POST", `/commands/${second}`, { ok: false, code: "auth_failed", message: "no" });
    expect((await admin.post(url, { change: null })).json().error.code).toBe("login_paused");
    expect((await sys("SELECT metadata FROM audit_logs WHERE target_id = $1 AND action = 'camera.picture_changed'", [cam2])).at(-1)!.metadata).toEqual({ brightness: 60 });
  });
  it("never reaches a private address from the server", async () => {
    await sys("UPDATE cameras SET host = '127.0.0.1', onvif_port = $2 WHERE id = $1", [cam, port]); calls = 0;
    expect((await admin.post(`/api/tenant/cameras/${cam}/controls`, { change: null })).json().command).toMatchObject({ status: "failed", code: "unreachable" });
    expect(calls).toBe(0);
  });
});

it("deleting a company deletes its clips, tests and picture data", async () => {
  await t.db.tx(SYSTEM_CONTEXT, (c) => purgeTenant(c, A.id));
  for (const x of ["event_clips", "camera_quality", "camera_detection_tests", "camera_commands", "evidence_settings"]) expect(await sys(`SELECT 1 FROM ${x} WHERE tenant_id = $1`, [A.id])).toHaveLength(0);
});
