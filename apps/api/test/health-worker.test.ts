/** Health worker jobs, run directly against the test database with stubbed camera networking. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, SYSTEM_CONTEXT, type Db } from "../src/db.js";
import { CredentialVault } from "../src/security/credentials.js";
import { checkCameraEndpoint } from "../src/security/ssrf.js";
import type { Gateway, PathConfig } from "../src/media/gateway.js";
import type { ProbeReport } from "../src/cameras/probe.js";
import { saveCredentials } from "../src/cameras/service.js";
import { checkCamera, dueDirectCameras, markSilentEdgeCameras, pruneHealth, reconcileGateway, type HealthDeps } from "../src/workers/health.js";
import { createTenant } from "./helpers.js";
import { TEST_DATABASE_URL } from "./env.js";

class FakeGateway implements Gateway {
  enabled = true;
  paths = new Map<string, PathConfig>();
  async upsertPath(n: string, c: PathConfig) { this.paths.set(n, c); }
  async deletePath(n: string) { this.paths.delete(n); }
  async getPath() { return null; }
  async listConfiguredPaths(p: string) { return [...this.paths.keys()].filter((k) => k.startsWith(p)); }
  async kickReaders() { return 0; }
}

let db: Db;
let up = true;
let dnsIp = "8.8.4.4";
const gateway = new FakeGateway();
const vault = new CredentialVault(`1:${Buffer.alloc(32, 7).toString("base64")}`);
const resolve = async () => [dnsIp];
const deps = (): HealthDeps => ({
  db, vault, gateway,
  cameraNet: {
    resolve,
    checkEndpoint: (h, p) => checkCameraEndpoint(h, p, resolve),
    probe: async (input): Promise<ProbeReport> => {
      const chk = await checkCameraEndpoint(input.host, input.rtspPort, resolve);
      const ok = up && chk.ok;
      const code = !chk.ok ? (chk.code as "private_address") : up ? null : "timeout";
      return { ok, code, message: null, address: dnsIp, rtspPort: input.rtspPort, steps: [], checkedAt: new Date().toISOString(),
        main: ok ? { path: input.path!, codec: "H264", width: 1280, height: 720, fps: 12, codecSupport: "supported", latencyMs: 30 } : null,
        sub: null, device: null, onvifProfiles: [] };
    },
  },
});

let T: Awaited<ReturnType<typeof createTenant>>;
let camId: string;

beforeAll(async () => {
  db = createDb(TEST_DATABASE_URL);
  T = await createTenant(db, "Worker");
  camId = await db.tx(SYSTEM_CONTEXT, async (c) => {
    const id = (await c.query(`INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, host, port, rtsp_path)
      VALUES ($1, $2, 'Gate', 'rtsp', 'direct', 'gate.example.com', 554, '/stream1') RETURNING id`, [T.id, T.branchId])).rows[0].id;
    await saveCredentials(c, vault, T.id, id, { username: "admin", password: "pw" });
    return id;
  });
});
afterAll(async () => { await db.close(); });

const camera = async () => (await db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT * FROM cameras WHERE id = $1", [camId]))).rows[0];
const forceDue = () => db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE cameras SET last_health_check_at = now() - interval '2 minutes' WHERE id = $1", [camId]));

describe("health checks", () => {
  it("queues due cameras and records a healthy check", async () => {
    expect(await dueDirectCameras(db)).toContain(camId);
    expect(await checkCamera(deps(), camId)).toEqual({ ok: true, code: null });
    const cam = await camera();
    expect(cam).toMatchObject({ status: "online", stream_status: "available", resolution: "1280x720", health_fail_streak: 0 });
    expect(await dueDirectCameras(db)).not.toContain(camId); // just checked
    expect(gateway.paths.get(`cam/${camId}/main`)?.source).toBe("rtsp://admin:pw@8.8.4.4:554/stream1");
  });

  it("goes unstable after one failure and offline after two", async () => {
    up = false;
    await forceDue(); await checkCamera(deps(), camId);
    expect((await camera()).status).toBe("unstable");
    await forceDue(); await checkCamera(deps(), camId);
    const cam = await camera();
    expect(cam).toMatchObject({ status: "offline", health_fail_streak: 2, last_error_code: "timeout" });
    up = true;
    await forceDue(); await checkCamera(deps(), camId);
    expect((await camera()).status).toBe("unstable"); // recovered, but flapping in recent history
  });

  it("removes the stream if the camera's DNS starts pointing at a private address", async () => {
    dnsIp = "10.1.2.3";
    await forceDue(); await checkCamera(deps(), camId);
    expect(gateway.paths.has(`cam/${camId}/main`)).toBe(false);
    expect((await camera()).last_error_code).toBe("private_address");
    dnsIp = "8.8.4.4";
    await forceDue(); await checkCamera(deps(), camId);
    expect(gateway.paths.get(`cam/${camId}/main`)?.source).toContain("8.8.4.4");
  });

  it("marks cameras of a silent Edge device offline", async () => {
    const edgeCam = await db.tx(SYSTEM_CONTEXT, async (c) => {
      const d = (await c.query(`INSERT INTO edge_devices (tenant_id, branch_id, name, status, token_hash, last_seen_at)
        VALUES ($1, $2, 'E', 'active', $3, now() - interval '10 minutes') RETURNING id`, [T.id, T.branchId, Buffer.from("x".repeat(32))])).rows[0].id;
      return (await c.query(`INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, edge_device_id, host, rtsp_path, status)
        VALUES ($1, $2, 'Yard', 'rtsp', 'edge', $3, '192.168.0.9', '/live', 'online') RETURNING id`, [T.id, T.branchId, d])).rows[0].id;
    });
    expect(await markSilentEdgeCameras(db)).toBeGreaterThanOrEqual(1);
    const cam = (await db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT status, last_error_code FROM cameras WHERE id = $1", [edgeCam]))).rows[0];
    expect(cam).toEqual({ status: "unstable", last_error_code: "edge_offline" });
  });

  it("reconciles the gateway: removes orphans and streams of suspended companies", async () => {
    gateway.paths.set("cam/00000000-0000-4000-8000-000000000000/main", { source: "publisher" });
    let r = await reconcileGateway(deps());
    expect(gateway.paths.has("cam/00000000-0000-4000-8000-000000000000/main")).toBe(false);
    expect(gateway.paths.has(`cam/${camId}/main`)).toBe(true);
    expect(r.removed).toBeGreaterThanOrEqual(1);

    await db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE tenants SET status = 'suspended' WHERE id = $1", [T.id]));
    r = await reconcileGateway(deps());
    expect([...gateway.paths.keys()].some((k) => k.includes(camId))).toBe(false);
    expect(await dueDirectCameras(db)).not.toContain(camId);
    await db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE tenants SET status = 'active' WHERE id = $1", [T.id]));
  });

  it("prunes health history past the retention period", async () => {
    await db.tx(SYSTEM_CONTEXT, (c) => c.query(
      "INSERT INTO camera_health (tenant_id, camera_id, status, checked_at) VALUES ($1, $2, 'online', now() - interval '40 days')", [T.id, camId]));
    expect(await pruneHealth(db)).toBeGreaterThanOrEqual(1);
  });
});
