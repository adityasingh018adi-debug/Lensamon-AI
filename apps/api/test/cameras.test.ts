/**
 * Phase 3 camera system: plan limits, credential secrecy, SSRF rules, Edge devices, playback
 * tokens, the media gateway auth hook, viewer access and tenant isolation.
 * Network access is stubbed here; the real RTSP/ONVIF code is exercised in probe.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import type { CameraNet } from "../src/app.js";
import type { Gateway, PathConfig } from "../src/media/gateway.js";
import { checkCameraEndpoint } from "../src/security/ssrf.js";
import type { ProbeReport } from "../src/cameras/probe.js";
import { PROBE_MESSAGES, type ProbeErrorCode } from "../src/cameras/rtsp.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

const CAM_PASSWORD = "S3cret-Cam-P@ss/word";
const HOOK_KEY = "hook-secret-hook-secret-hook-secret";
const API_PASS = "mediamtx-api-password-0123456789";

// Fake DNS: example.com hosts are public, internal.example.org points at a private address.
const resolve = async (h: string) => (h === "internal.example.org" ? ["10.0.0.5"] : h.endsWith(".example.com") ? ["8.8.4.4"] : []);

function report(ok: boolean, code: ProbeErrorCode | null, path: string | null): ProbeReport {
  return {
    ok, code, message: code ? PROBE_MESSAGES[code] : null, address: "8.8.4.4", rtspPort: 554,
    steps: [{ step: "address", ok: true }, { step: "main_stream", ok, ...(code ? { code } : {}) }],
    main: ok ? { path: path!, codec: "H264", width: 1920, height: 1080, fps: 15, codecSupport: "supported", latencyMs: 12 } : null,
    sub: null, device: { manufacturer: null, model: null, firmware: null, server: "Lab" }, onvifProfiles: [], checkedAt: new Date().toISOString(),
  };
}

const cameraNet: CameraNet = {
  resolve,
  checkEndpoint: (host, port) => checkCameraEndpoint(host, port, resolve),
  probe: async (input) => {
    const chk = await checkCameraEndpoint(input.host, input.rtspPort, resolve);
    if (!chk.ok) return report(false, chk.code as ProbeErrorCode, null);
    if (input.host.startsWith("badauth")) return report(false, "auth_failed", null);
    if (input.host.startsWith("down")) return report(false, "unreachable", null);
    const r = report(true, null, input.path);
    if (input.subPath) {
      r.sub = { ...r.main!, path: input.subPath, width: 640, height: 360 };
      r.steps.push({ step: "sub_stream", ok: true });
    }
    return r;
  },
};

class FakeGateway implements Gateway {
  enabled = true;
  paths = new Map<string, PathConfig>();
  kicked: string[] = [];
  async upsertPath(name: string, conf: PathConfig) { this.paths.set(name, conf); }
  async deletePath(name: string) { this.paths.delete(name); }
  async getPath() { return null; }
  async listConfiguredPaths(prefix: string) { return [...this.paths.keys()].filter((k) => k.startsWith(prefix)); }
  async kickReaders(p: string) { this.kicked.push(p); return 0; }
}

let t: TestCtx;
let off: TestCtx; // same DB, live video disabled
const gateway = new FakeGateway();
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
let adminA: Agent, viewerA: Agent, adminB: Agent;

const direct = (over: Record<string, unknown> = {}) => ({
  name: "Main Gate", branchId: A.branchId, connectionMode: "direct", protocol: "rtsp", host: "cam1.example.com",
  rtspPort: 554, vendorTemplate: "hikvision", channel: 1, username: "admin", password: CAM_PASSWORD, ...over,
});

const hook = (body: Record<string, unknown>, key = HOOK_KEY) =>
  t.app.inject({ method: "POST", url: `/api/internal/media/auth?key=${encodeURIComponent(key)}`, payload: body });

beforeAll(async () => {
  const env = {
    MEDIA_GATEWAY_ENABLED: "true", MEDIAMTX_API_PASSWORD: API_PASS, MEDIA_HOOK_SECRET: HOOK_KEY,
    MEDIA_TOKEN_SECRET: "media-token-secret-media-token-secret", MEDIA_PUBLIC_WEBRTC_URL: "https://media.lensmon.test",
  };
  t = await makeApp({ env, overrides: { gateway, cameraNet } });
  off = await makeApp({ overrides: { cameraNet } });
  A = await createTenant(t.db, "CamAlpha");
  B = await createTenant(t.db, "CamBravo");
  adminA = await new Agent(t.app).login(A.adminEmail);
  viewerA = await new Agent(t.app).login(A.viewerEmail);
  adminB = await new Agent(t.app).login(B.adminEmail);
});
afterAll(async () => { await t.app.close(); await off.app.close(); await t.db.close(); await off.db.close(); });

describe("adding cameras", () => {
  let camId: string;

  it("tests and saves a direct camera, filling the path from the brand template", async () => {
    const res = await adminA.post("/api/tenant/cameras", direct());
    expect(res.statusCode).toBe(201);
    camId = res.json().camera.id;
    expect(res.json().report.ok).toBe(true);
    const cam = (await adminA.get(`/api/tenant/cameras/${camId}`)).json().camera;
    expect(cam.status).toBe("online");
    expect(cam.rtsp_path).toBe("/Streaming/Channels/101");
    expect(cam.rtsp_sub_path).toBe("/Streaming/Channels/102");
    expect(cam.resolution).toBe("1920x1080");
    expect(cam.has_credentials).toBe(true);
  });

  it("never returns the camera password, in any response, and stores it encrypted", async () => {
    for (const url of ["/api/tenant/cameras", `/api/tenant/cameras/${camId}`, "/api/tenant/camera-health", "/api/tenant/cameras/meta", "/api/tenant/audit-logs"]) {
      const body = (await adminA.get(url)).body;
      expect(body).not.toContain(CAM_PASSWORD);
      expect(body).not.toContain("password");
    }
    const row = (await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT ciphertext FROM camera_credentials WHERE camera_id = $1", [camId]))).rows[0];
    expect(row.ciphertext.toString("utf8")).not.toContain(CAM_PASSWORD);
    const audits = (await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT metadata::text AS m FROM audit_logs WHERE target_id = $1", [camId]))).rows;
    expect(audits.length).toBeGreaterThan(0);
    expect(audits.map((r) => r.m).join()).not.toContain(CAM_PASSWORD);
  });

  it("configures the gateway with the validated IP (not the host name) and encoded credentials", () => {
    const main = gateway.paths.get(`cam/${camId}/main`);
    expect(main?.source).toBe(`rtsp://admin:${encodeURIComponent(CAM_PASSWORD)}@8.8.4.4:554/Streaming/Channels/101`);
    expect(main?.sourceOnDemand).toBe(true);
    expect(gateway.paths.get(`cam/${camId}/sub`)?.source).toContain("/Streaming/Channels/102");
  });

  it("hides connection details from viewers", async () => {
    await adminA.put(`/api/tenant/users/${A.viewerId}/camera-grants`, { cameraIds: [camId] });
    const cams = (await viewerA.get("/api/tenant/cameras")).json().cameras;
    expect(cams).toHaveLength(1);
    expect(cams[0]).not.toHaveProperty("host");
    expect(cams[0]).not.toHaveProperty("rtsp_path");
    expect(cams[0]).not.toHaveProperty("has_credentials");
  });

  it("refuses private and reserved addresses for direct cameras (SSRF)", async () => {
    for (const host of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "internal.example.org", "192.168.1.10", "::1"]) {
      const res = await adminA.post("/api/tenant/cameras", direct({ host, skipTest: host.includes("169") }));
      expect(res.statusCode, host).toBe(400);
      expect(res.json().error.code).toBe("private_address");
    }
    const t2 = await adminA.post("/api/tenant/cameras/test", direct({ host: "10.1.1.1" }));
    expect(t2.json().report.code).toBe("private_address");
  });

  it("refuses non-camera ports and malformed input", async () => {
    expect((await adminA.post("/api/tenant/cameras", direct({ rtspPort: 5432 }))).json().error.code).toBe("port_not_allowed");
    expect((await adminA.post("/api/tenant/cameras", direct({ host: "rtsp://cam1.example.com/x" }))).statusCode).toBe(400);
    expect((await adminA.post("/api/tenant/cameras", direct({ vendorTemplate: "custom", rtspPath: "/live@evil" }))).json().error.code).toBe("invalid_path");
    expect((await adminA.post("/api/tenant/cameras", direct({ vendorTemplate: "custom", rtspPath: null }))).json().error.code).toBe("path_required");
  });

  it("saves a camera that fails its test, with a clear status", async () => {
    const res = await adminA.post("/api/tenant/cameras", direct({ name: "Back Door", host: "badauth.example.com" }));
    expect(res.statusCode).toBe(201);
    expect(res.json().report.code).toBe("auth_failed");
    const cam = (await adminA.get(`/api/tenant/cameras/${res.json().camera.id}`)).json().camera;
    expect(cam.status).toBe("auth_failed");
    expect(cam.last_error_message).toMatch(/username or password/);
  });

  it("keeps the stored password when an edit leaves the password blank", async () => {
    await adminA.patch(`/api/tenant/cameras/${camId}`, { username: "admin", password: "" });
    expect(gateway.paths.get(`cam/${camId}/main`)?.source).toContain(encodeURIComponent(CAM_PASSWORD));
  });

  it("changing only the login keeps every other setting", async () => {
    await adminA.patch(`/api/tenant/cameras/${camId}`, { aiEnabled: true, tags: ["kitchen"], rtspTransport: "udp" });
    const before = (await adminA.get(`/api/tenant/cameras/${camId}`)).json().camera;
    expect(before).toMatchObject({ ai_enabled: true, tags: ["kitchen"], rtsp_transport: "udp" });
    expect((await adminA.patch(`/api/tenant/cameras/${camId}`, { username: "admin", password: CAM_PASSWORD })).statusCode).toBe(200);
    const after = (await adminA.get(`/api/tenant/cameras/${camId}`)).json().camera;
    for (const k of ["ai_enabled", "tags", "rtsp_transport", "rtsp_port", "rtsp_path", "rtsp_sub_path", "vendor_template", "name", "branch_id"]) expect(after[k]).toEqual(before[k]);
    await adminA.patch(`/api/tenant/cameras/${camId}`, { aiEnabled: false, tags: [], rtspTransport: "tcp" });
  });

  it("viewers cannot add, edit, test or delete cameras", async () => {
    expect((await viewerA.post("/api/tenant/cameras", direct())).statusCode).toBe(403);
    expect((await viewerA.post("/api/tenant/cameras/test", direct())).statusCode).toBe(403);
    expect((await viewerA.patch(`/api/tenant/cameras/${camId}`, { name: "x" })).statusCode).toBe(403);
    expect((await viewerA.del(`/api/tenant/cameras/${camId}`)).statusCode).toBe(403);
  });
});

describe("subscription camera limits", () => {
  it("enforces the plan's camera limit (starter = 4) and frees a slot on delete", async () => {
    const used = (await adminA.get("/api/tenant/cameras/meta")).json().usage;
    expect(used.limit).toBe(4);
    const ids: string[] = [];
    for (let i = used.used; i < 4; i++) {
      const r = await adminA.post("/api/tenant/cameras", direct({ name: `Cam ${i}`, skipTest: true }));
      expect(r.statusCode).toBe(201);
      ids.push(r.json().camera.id);
    }
    const over = await adminA.post("/api/tenant/cameras", direct({ name: "One too many", skipTest: true }));
    expect(over.statusCode).toBe(409);
    expect(over.json().error.code).toBe("camera_limit_reached");
    expect(over.json().error.details).toEqual({ used: 4, limit: 4 });

    expect((await adminA.del(`/api/tenant/cameras/${ids[0]}`)).statusCode).toBe(200);
    expect(gateway.paths.has(`cam/${ids[0]}/main`)).toBe(false);

    // Three parallel requests for the one free slot: exactly one wins.
    const results = await Promise.all([1, 2, 3].map((n) => adminA.post("/api/tenant/cameras", direct({ name: `Race ${n}`, skipTest: true }))));
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
  });

  it("uses limits from the database: a Super Admin increase takes effect immediately", async () => {
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE subscriptions SET extra_cameras = 1 WHERE tenant_id = $1", [A.id]));
    expect((await adminA.post("/api/tenant/cameras", direct({ name: "Extra", skipTest: true }))).statusCode).toBe(201);
    expect((await adminA.get("/api/tenant/cameras/meta")).json().usage).toMatchObject({ used: 5, limit: 5 });
  });

  it("clients cannot raise their own limit, even directly in the database", async () => {
    await expect(t.db.tx({ tenantId: A.id, userId: A.adminId, isPlatformAdmin: false },
      (c) => c.query("UPDATE subscriptions SET camera_limit = 1000 WHERE tenant_id = $1 RETURNING id", [A.id]))).resolves.toMatchObject({ rowCount: 0 });
    const lim = (await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT camera_limit FROM subscriptions WHERE tenant_id = $1", [A.id]))).rows[0];
    expect(lim.camera_limit).toBe(4);
  });

  it("blocks adding cameras and live view when the subscription has expired", async () => {
    const C = await createTenant(t.db, "Expired");
    const admin = await new Agent(t.app).login(C.adminEmail);
    const cam = await admin.post("/api/tenant/cameras", { ...direct(), branchId: C.branchId, skipTest: true });
    expect(cam.statusCode).toBe(201);
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query(
      "UPDATE subscriptions SET current_period_start = now() - interval '40 days', current_period_end = now() - interval '1 day' WHERE tenant_id = $1", [C.id]));
    const add = await admin.post("/api/tenant/cameras", { ...direct(), branchId: C.branchId, skipTest: true });
    expect(add.statusCode).toBe(403);
    expect(add.json().error.code).toBe("subscription_inactive");
    const play = await admin.post(`/api/tenant/cameras/${cam.json().camera.id}/playback`, {});
    expect(play.json().error.code).toBe("subscription_inactive");
  });
});

describe("Edge devices", () => {
  let code: string, token: string, deviceId: string, edgeCamId: string, otherDeviceToken: string;

  it("creates a device and shows the enrolment code once", async () => {
    const res = await adminA.post("/api/tenant/edge-devices", { name: "HQ Edge", branchId: A.branchId });
    expect(res.statusCode).toBe(201);
    code = res.json().enrollmentCode;
    deviceId = res.json().device.id;
    expect(code).toMatch(/^LM-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect((await adminA.get("/api/tenant/edge-devices")).body).not.toContain(code);
  });

  it("enrols once with the code; the code cannot be reused", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/edge/v1/enroll", payload: { code: code.toLowerCase(), hostname: "edge-01" } });
    expect(r.statusCode).toBe(200);
    token = r.json().deviceToken;
    expect(token).toMatch(/^lmedge_/);
    const again = await t.app.inject({ method: "POST", url: "/api/edge/v1/enroll", payload: { code } });
    expect(again.statusCode).toBe(400);
  });

  it("allows LAN addresses for cameras behind an Edge device", async () => {
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE subscriptions SET extra_cameras = 10 WHERE tenant_id = $1", [A.id]));
    const res = await adminA.post("/api/tenant/cameras", {
      name: "Warehouse", branchId: A.branchId, connectionMode: "edge", edgeDeviceId: deviceId, protocol: "rtsp",
      host: "192.168.1.20", vendorTemplate: "dahua", channel: 3, username: "admin", password: CAM_PASSWORD,
    });
    expect(res.statusCode).toBe(201);
    edgeCamId = res.json().camera.id;
    expect(res.json().report).toBeNull();
    expect(gateway.paths.get(`cam/${edgeCamId}/main`)).toEqual({ source: "publisher" });
  });

  it("sends a device only its own cameras, with credentials, and nothing to other devices", async () => {
    const cfg = await t.app.inject({ method: "GET", url: "/api/edge/v1/config", headers: { authorization: `Bearer ${token}` } });
    expect(cfg.statusCode).toBe(200);
    const cams = cfg.json().cameras;
    expect(cams).toHaveLength(1);
    expect(cams[0]).toMatchObject({ id: edgeCamId, host: "192.168.1.20", rtspPath: "/cam/realmonitor?channel=3&subtype=0", password: CAM_PASSWORD });

    const other = await adminB.post("/api/tenant/edge-devices", { name: "B Edge", branchId: B.branchId });
    const enr = await t.app.inject({ method: "POST", url: "/api/edge/v1/enroll", payload: { code: other.json().enrollmentCode } });
    otherDeviceToken = enr.json().deviceToken;
    const cfgB = await t.app.inject({ method: "GET", url: "/api/edge/v1/config", headers: { authorization: `Bearer ${otherDeviceToken}` } });
    expect(cfgB.json().cameras).toEqual([]);
    expect(cfgB.body).not.toContain(CAM_PASSWORD);
  });

  it("records health reports for its own cameras only", async () => {
    const send = (tok: string) => t.app.inject({ method: "POST", url: "/api/edge/v1/health", headers: { authorization: `Bearer ${tok}` },
      payload: { results: [{ cameraId: edgeCamId, ok: true, latencyMs: 8, codec: "H264", width: 1280, height: 720, fps: 15 }] } });
    expect((await send(otherDeviceToken)).json().accepted).toBe(0);
    expect((await adminA.get(`/api/tenant/cameras/${edgeCamId}`)).json().camera.status).toBe("not_configured");
    expect((await send(token)).json().accepted).toBe(1);
    const cam = (await adminA.get(`/api/tenant/cameras/${edgeCamId}`)).json().camera;
    expect(cam).toMatchObject({ status: "online", resolution: "1280x720" });
  });

  it("rejects Edge devices from another branch or another company", async () => {
    const r = await adminB.post("/api/tenant/cameras", {
      name: "Sneaky", branchId: B.branchId, connectionMode: "edge", edgeDeviceId: deviceId, protocol: "rtsp", host: "192.168.1.30", rtspPath: "/live",
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("edge_device_required");
  });

  it("lets only the owning device publish a camera's stream", async () => {
    const pub = (password: string, cam = edgeCamId) => hook({ action: "publish", user: "edge", password, path: `cam/${cam}/main`, protocol: "rtsp" });
    expect((await pub(token)).statusCode).toBe(200);
    expect((await pub(otherDeviceToken)).statusCode).toBe(403);
    expect((await pub("lmedge_guess")).statusCode).toBe(403);
  });

  it("revoking a device stops its token immediately", async () => {
    expect((await adminA.post(`/api/tenant/edge-devices/${deviceId}/revoke`)).statusCode).toBe(200);
    const cfg = await t.app.inject({ method: "GET", url: "/api/edge/v1/config", headers: { authorization: `Bearer ${token}` } });
    expect(cfg.statusCode).toBe(401);
    expect((await hook({ action: "publish", user: "edge", password: token, path: `cam/${edgeCamId}/main` })).statusCode).toBe(403);
    expect((await adminA.get(`/api/tenant/cameras/${edgeCamId}`)).json().camera.status).toBe("offline");
  });
});

describe("live playback and the media gateway hook", () => {
  let camId: string;
  beforeAll(async () => {
    camId = (await adminA.get("/api/tenant/cameras")).json().cameras.find((c: { name: string }) => c.name === "Main Gate").id;
  });

  it("issues a short-lived token for the sub-stream, falling back to main", async () => {
    const res = await adminA.post(`/api/tenant/cameras/${camId}/playback`, { stream: "sub" });
    expect(res.statusCode).toBe(200);
    const p = res.json();
    expect(p.stream).toBe("sub");
    expect(p.whepUrl).toBe(`https://media.lensmon.test/cam/${camId}/sub/whep`);
    expect(new Date(p.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(121_000);
  });

  it("the gateway accepts the token only for its own path, and ends the session on time", async () => {
    const { token } = (await adminA.post(`/api/tenant/cameras/${camId}/playback`, { stream: "main" })).json();
    const ok = await hook({ action: "read", token, path: `cam/${camId}/main`, protocol: "webrtc" });
    expect(ok.statusCode).toBe(200);
    expect(new Date(ok.json().expireAt).getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    expect((await hook({ action: "read", token, path: `cam/${camId}/sub`, protocol: "webrtc" })).statusCode).toBe(403);
    expect((await hook({ action: "read", token: token.slice(0, -2) + "xx", path: `cam/${camId}/main` })).statusCode).toBe(403);
    expect((await hook({ action: "read", token, path: `cam/${camId}/main` }, "wrong-key")).statusCode).toBe(401);
    expect((await hook({ action: "playback", token, path: `cam/${camId}/main` })).statusCode).toBe(403);
  });

  it("viewers can only watch cameras granted to them, and lose access when it is removed", async () => {
    const res = await viewerA.post(`/api/tenant/cameras/${camId}/playback`, {});
    expect(res.statusCode).toBe(200);
    const { token } = res.json();
    const others = (await adminA.get("/api/tenant/cameras")).json().cameras.filter((c: { id: string }) => c.id !== camId);
    expect((await viewerA.post(`/api/tenant/cameras/${others[0].id}/playback`, {})).statusCode).toBe(404);

    await adminA.put(`/api/tenant/users/${A.viewerId}/camera-grants`, { cameraIds: [] });
    expect((await hook({ action: "read", token, path: `cam/${camId}/sub` })).statusCode).toBe(403);
    expect((await viewerA.post(`/api/tenant/cameras/${camId}/playback`, {})).statusCode).toBe(404);
  });

  it("only the API service may use the gateway's control API", async () => {
    expect((await hook({ action: "api", user: "lensmon-api", password: API_PASS })).statusCode).toBe(200);
    expect((await hook({ action: "api", user: "lensmon-api", password: "nope" })).statusCode).toBe(403);
    expect((await hook({ action: "api" })).statusCode).toBe(403);
  });

  it("explains that live video is off when no gateway is configured", async () => {
    const admin = await new Agent(off.app).login(A.adminEmail);
    const res = await admin.post(`/api/tenant/cameras/${camId}/playback`, {});
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("live_video_unavailable");
  });
});

describe("camera tenant isolation", () => {
  let camId: string;
  beforeAll(async () => { camId = (await adminA.get("/api/tenant/cameras")).json().cameras[0].id; });

  it("B cannot read, change, test, watch, favourite or delete A's camera", async () => {
    expect((await adminB.get(`/api/tenant/cameras/${camId}`)).statusCode).toBe(404);
    expect((await adminB.patch(`/api/tenant/cameras/${camId}`, { name: "Mine now" })).statusCode).toBe(404);
    expect((await adminB.post(`/api/tenant/cameras/${camId}/check`)).statusCode).toBe(404);
    expect((await adminB.post(`/api/tenant/cameras/${camId}/playback`, {})).statusCode).toBe(404);
    expect((await adminB.put(`/api/tenant/cameras/${camId}/favourite`, {})).statusCode).toBe(404);
    expect((await adminB.get(`/api/tenant/cameras/${camId}/health`)).statusCode).toBe(404);
    expect((await adminB.del(`/api/tenant/cameras/${camId}`)).statusCode).toBe(404);
    expect((await adminB.get("/api/tenant/cameras")).json().cameras).toEqual([]);
  });

  it("B cannot grant A's camera to its own viewer or use A's saved credentials", async () => {
    const g = await adminB.put(`/api/tenant/users/${B.viewerId}/camera-grants`, { cameraIds: [camId] });
    expect(g.statusCode).toBe(400);
    const tst = await adminB.post("/api/tenant/cameras/test", { ...direct(), branchId: B.branchId, cameraId: camId, username: undefined, password: undefined });
    expect(tst.statusCode).toBe(404);
  });

  it("the database hides A's camera credentials from B's context", async () => {
    const rows = (await t.db.tx({ tenantId: B.id, userId: B.adminId, isPlatformAdmin: false },
      (c) => c.query("SELECT camera_id FROM camera_credentials"))).rows;
    expect(rows).toEqual([]);
  });
});
