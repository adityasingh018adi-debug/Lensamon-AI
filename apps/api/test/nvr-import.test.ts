/**
 * NVR / DVR channel import: many channels of one recorder added in one step, with the same plan,
 * credential, SSRF and tenant rules as single cameras.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import type { CameraNet } from "../src/app.js";
import { checkCameraEndpoint } from "../src/security/ssrf.js";
import type { ProbeReport } from "../src/cameras/probe.js";
import { PROBE_MESSAGES, type ProbeErrorCode } from "../src/cameras/rtsp.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

const NVR_PASSWORD = "Nvr-S3cret/P@ss";
const resolve = async (h: string) => (h === "lan.example.org" ? ["192.168.1.108"] : h.endsWith(".example.com") ? ["8.8.4.4"] : []);
const probed: string[] = [];

function report(ok: boolean, code: ProbeErrorCode | null, path: string | null, subPath: string | null): ProbeReport {
  return {
    ok, code, message: code ? PROBE_MESSAGES[code] : null, address: "8.8.4.4", rtspPort: 554,
    steps: [{ step: "address", ok: true }, { step: "main_stream", ok, ...(code ? { code } : {}) }, ...(ok && subPath ? [{ step: "sub_stream" as const, ok: true }] : [])],
    main: ok ? { path: path!, codec: "H264", width: 1920, height: 1080, fps: 15, codecSupport: "supported", latencyMs: 9 } : null,
    sub: ok && subPath ? { path: subPath, codec: "H264", width: 704, height: 576, fps: 15, codecSupport: "supported", latencyMs: 9 } : null,
    device: { manufacturer: null, model: null, firmware: null, server: "Lab" }, onvifProfiles: [], checkedAt: new Date().toISOString(),
  };
}

// Channel 3 has no camera plugged in; the "badauth" recorder rejects the login.
const cameraNet: CameraNet = {
  resolve,
  checkEndpoint: (host, port) => checkCameraEndpoint(host, port, resolve),
  probe: async (input) => {
    probed.push(`${input.host}${input.path}`);
    const chk = await checkCameraEndpoint(input.host, input.rtspPort, resolve);
    if (!chk.ok) return report(false, chk.code as ProbeErrorCode, null, null);
    if (input.host.startsWith("badauth")) return report(false, "auth_failed", null, null);
    if (input.path?.includes("channel=3&")) return report(false, "stream_not_found", null, null);
    return report(true, null, input.path ?? null, input.subPath ?? null);
  },
};

let t: TestCtx;
let T: Awaited<ReturnType<typeof createTenant>>;
let O: Awaited<ReturnType<typeof createTenant>>;
let admin: Agent, viewer: Agent, other: Agent;

const body = (over: Record<string, unknown> = {}) => ({
  branchId: T.branchId, connectionMode: "direct", host: "nvr.example.com", rtspPort: 554, vendorTemplate: "dahua",
  username: "admin", password: NVR_PASSWORD, channels: [{ channel: 1 }, { channel: 2, name: "Loading dock" }, { channel: 3 }], ...over,
});
const setLimit = (tenantId: string, n: number) =>
  t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE subscriptions SET camera_limit = $2 WHERE tenant_id = $1", [tenantId, n]));

beforeAll(async () => {
  t = await makeApp({ overrides: { cameraNet } });
  T = await createTenant(t.db, "NvrTango");
  O = await createTenant(t.db, "NvrOscar");
  await setLimit(T.id, 40);
  admin = await new Agent(t.app).login(T.adminEmail);
  viewer = await new Agent(t.app).login(T.viewerEmail);
  other = await new Agent(t.app).login(O.adminEmail);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("NVR channel import", () => {
  it("tests every channel and adds only the ones that work (direct mode)", async () => {
    const res = await admin.post("/api/tenant/cameras/nvr-import", body());
    expect(res.statusCode).toBe(201);
    const out = res.json();
    expect(out.added.map((x: { channel: number }) => x.channel)).toEqual([1, 2]);
    expect(out.added.map((x: { name: string }) => x.name)).toEqual(["Channel 1", "Loading dock"]);
    expect(out.failed).toEqual([expect.objectContaining({ channel: 3, code: "stream_not_found" })]);
    const cam = (await admin.get(`/api/tenant/cameras/${out.added[1].id}`)).json().camera;
    expect(cam).toMatchObject({ protocol: "nvr_channel", rtsp_path: "/cam/realmonitor?channel=2&subtype=0",
      rtsp_sub_path: "/cam/realmonitor?channel=2&subtype=1", status: "online", has_credentials: true });
  });

  it("never returns the recorder password", async () => {
    for (const url of ["/api/tenant/cameras", "/api/tenant/audit-logs"]) expect((await admin.get(url)).body).not.toContain(NVR_PASSWORD);
  });

  it("skips channels already added, so importing again only adds new ones", async () => {
    const res = await admin.post("/api/tenant/cameras/nvr-import", body({ channels: [{ channel: 1 }, { channel: 2 }, { channel: 4 }] }));
    expect(res.statusCode).toBe(201);
    expect(res.json().added.map((x: { channel: number }) => x.channel)).toEqual([4]);
    expect(res.json().skipped.map((x: { channel: number }) => x.channel)).toEqual([1, 2]);
  });

  it("adds nothing when the login is wrong, and says why for each channel", async () => {
    const res = await admin.post("/api/tenant/cameras/nvr-import", body({ host: "badauth.example.com", channels: [{ channel: 1 }, { channel: 2 }] }));
    expect(res.statusCode).toBe(200);
    expect(res.json().added).toEqual([]);
    expect(res.json().failed.every((f: { code: string }) => f.code === "auth_failed")).toBe(true);
  });

  it("refuses private addresses in direct mode before testing any channel", async () => {
    probed.length = 0;
    const res = await admin.post("/api/tenant/cameras/nvr-import", body({ host: "192.168.1.108" }));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("private_address");
    expect(probed).toEqual([]);
  });

  it("is all-or-nothing against the plan's camera limit", async () => {
    const used = (await admin.get("/api/tenant/cameras")).json().cameras.length;
    await setLimit(T.id, used + 2);
    const res = await admin.post("/api/tenant/cameras/nvr-import", body({ host: "nvr2.example.com", channels: [{ channel: 1 }, { channel: 2 }, { channel: 4 }] }));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("camera_limit_reached");
    expect((await admin.get("/api/tenant/cameras")).json().cameras.length).toBe(used);
    await setLimit(T.id, 40);
  });

  it("adds LAN recorders through an Edge device without testing from the cloud", async () => {
    const dev = (await admin.post("/api/tenant/edge-devices", { name: "Site gateway", branchId: T.branchId })).json();
    probed.length = 0;
    const res = await admin.post("/api/tenant/cameras/nvr-import", body({
      connectionMode: "edge", edgeDeviceId: dev.device?.id ?? dev.id, host: "192.168.1.108", channels: [{ channel: 1 }, { channel: 21 }] }));
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ testedOnDevice: true, failed: [] });
    expect(res.json().added.map((x: { name: string }) => x.name)).toEqual(["Channel 1", "Channel 21"]);
    expect(probed).toEqual([]);
  });

  it("rejects duplicate channels, too many channels and unknown brands", async () => {
    expect((await admin.post("/api/tenant/cameras/nvr-import", body({ channels: [{ channel: 5 }, { channel: 5 }] }))).statusCode).toBe(400);
    expect((await admin.post("/api/tenant/cameras/nvr-import", body({ channels: Array.from({ length: 65 }, (_, i) => ({ channel: i + 1 })) }))).statusCode).toBe(400);
    expect((await admin.post("/api/tenant/cameras/nvr-import", body({ vendorTemplate: "custom" }))).statusCode).toBe(400);
  });

  it("needs camera management permission", async () => {
    expect((await viewer.post("/api/tenant/cameras/nvr-import", body())).statusCode).toBe(403);
  });

  it("cannot use another company's branch or Edge device", async () => {
    const res = await other.post("/api/tenant/cameras/nvr-import", body({ host: "nvr3.example.com", channels: [{ channel: 1 }] }));
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect((await other.get("/api/tenant/cameras")).json().cameras).toEqual([]);
  });
});
