/**
 * Camera domain logic shared by the API routes, the Edge API and the health worker.
 */
import net from "node:net";
import type pg from "pg";
import type { CredentialVault } from "../security/credentials.js";
import { checkCameraEndpoint } from "../security/ssrf.js";
import { streamPath, type Gateway } from "../media/gateway.js";
import type { ProbeReport } from "./probe.js";
import { PROBE_MESSAGES, type ProbeErrorCode } from "./rtsp.js";

export type Creds = { username: string; password: string };

export type CameraRow = {
  id: string; tenant_id: string; branch_id: string; name: string; connection_mode: "edge" | "direct";
  protocol: "rtsp" | "onvif" | "nvr_channel" | "gateway"; host: string | null; port: number | null;
  rtsp_path: string | null; rtsp_sub_path: string | null; onvif_port: number | null; rtsp_transport: "tcp" | "udp";
  edge_device_id: string | null; status: string; health_fail_streak: number; deleted_at: string | null;
};

const aad = (tenantId: string, cameraId: string) => `camera:${tenantId}:${cameraId}`;

export async function saveCredentials(c: pg.PoolClient, vault: CredentialVault, tenantId: string, cameraId: string, creds: Creds | null) {
  if (!creds || (!creds.username && !creds.password)) {
    await c.query("DELETE FROM camera_credentials WHERE camera_id = $1", [cameraId]);
    return;
  }
  const s = vault.seal(JSON.stringify({ u: creds.username, p: creds.password }), aad(tenantId, cameraId));
  await c.query(
    `INSERT INTO camera_credentials (camera_id, tenant_id, ciphertext, iv, auth_tag, key_version)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (camera_id) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, iv = EXCLUDED.iv,
       auth_tag = EXCLUDED.auth_tag, key_version = EXCLUDED.key_version, updated_at = now()`,
    [cameraId, tenantId, s.ciphertext, s.iv, s.authTag, s.keyVersion]);
}

/** Server-side only. The result must never be put in an API response to a browser. */
export async function loadCredentials(c: pg.PoolClient, vault: CredentialVault, tenantId: string, cameraId: string): Promise<Creds | null> {
  const row = (await c.query("SELECT ciphertext, iv, auth_tag, key_version FROM camera_credentials WHERE camera_id = $1", [cameraId])).rows[0];
  if (!row) return null;
  const j = JSON.parse(vault.open({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag, keyVersion: row.key_version }, aad(tenantId, cameraId)));
  return { username: j.u ?? "", password: j.p ?? "" };
}

const hostForUrl = (ip: string) => (net.isIPv6(ip) ? `[${ip}]` : ip);

export type SyncResult = { ok: true; paths: string[] } | { ok: false; code: string; message: string };

/**
 * Makes the media gateway match the database for one camera. Direct cameras are pulled from the
 * SSRF-validated IP (not the host name, so a DNS change cannot redirect the gateway); Edge cameras
 * get publisher-only paths that only their own Edge device may push to.
 */
export async function syncCameraToGateway(
  gateway: Gateway, cam: CameraRow, creds: Creds | null,
  resolve?: (h: string) => Promise<string[]>,
): Promise<SyncResult> {
  const main = streamPath(cam.id, "main");
  const sub = streamPath(cam.id, "sub");
  if (!gateway.enabled) return { ok: true, paths: [] };
  // Edge cameras using ONVIF learn their path on site, so only direct cameras need one up front.
  if (cam.deleted_at || !cam.host || (cam.connection_mode === "direct" && !cam.rtsp_path)) {
    await gateway.kickReaders(main); await gateway.kickReaders(sub);
    await gateway.deletePath(main); await gateway.deletePath(sub);
    return { ok: true, paths: [] };
  }
  if (cam.connection_mode === "edge") {
    await gateway.upsertPath(main, { source: "publisher" });
    if (cam.rtsp_sub_path) await gateway.upsertPath(sub, { source: "publisher" }); else await gateway.deletePath(sub);
    return { ok: true, paths: cam.rtsp_sub_path ? [main, sub] : [main] };
  }
  const port = cam.port ?? 554;
  const check = await checkCameraEndpoint(cam.host, port, resolve);
  if (!check.ok) {
    await gateway.kickReaders(main); await gateway.kickReaders(sub);
    await gateway.deletePath(main); await gateway.deletePath(sub);
    return { ok: false, code: check.code, message: check.message };
  }
  if (!cam.rtsp_path) return { ok: false, code: "invalid_url", message: "No stream path" };
  const userinfo = creds?.username ? `${encodeURIComponent(creds.username)}:${encodeURIComponent(creds.password)}@` : "";
  const src = (p: string) => `rtsp://${userinfo}${hostForUrl(check.addresses[0]!)}:${port}${p}`;
  const common = { sourceOnDemand: true, sourceOnDemandStartTimeout: "10s", sourceOnDemandCloseAfter: "20s", rtspTransport: cam.rtsp_transport } as const;
  await gateway.upsertPath(main, { source: src(cam.rtsp_path), ...common });
  if (cam.rtsp_sub_path) await gateway.upsertPath(sub, { source: src(cam.rtsp_sub_path), ...common });
  else await gateway.deletePath(sub);
  return { ok: true, paths: cam.rtsp_sub_path ? [main, sub] : [main] };
}

// ---------------------------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------------------------
export type HealthResult = {
  ok: boolean;
  code: ProbeErrorCode | string | null;
  message?: string | null;
  latencyMs?: number | null;
  codec?: string | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
};

const REACHABILITY_CODES = new Set(["unreachable", "timeout", "network_error", "edge_offline", "dns_failed"]);

export function healthFromProbe(r: ProbeReport): HealthResult {
  return {
    ok: r.ok, code: r.code, message: r.message, latencyMs: r.main?.latencyMs ?? null,
    codec: r.main?.codec ?? null, width: r.main?.width ?? null, height: r.main?.height ?? null, fps: r.main?.fps ?? null,
  };
}

/** Status rules: one missed check is "unstable", two in a row is "offline"; flapping is "unstable". */
export function nextStatus(r: HealthResult, prevStreak: number, recentFailures: number): { status: string; streak: number; checkStatus: string } {
  if (r.ok) return { status: recentFailures >= 2 ? "unstable" : "online", streak: 0, checkStatus: "online" };
  const streak = prevStreak + 1;
  if (r.code === "auth_failed") return { status: "auth_failed", streak, checkStatus: "auth_failed" };
  if (r.code && REACHABILITY_CODES.has(r.code)) return { status: streak >= 2 ? "offline" : "unstable", streak, checkStatus: "offline" };
  return { status: "error", streak, checkStatus: "error" };
}

/** Records a health check and updates the camera's live status. Runs in the caller's transaction. */
export async function recordHealth(c: pg.PoolClient, cam: Pick<CameraRow, "id" | "tenant_id" | "health_fail_streak">, r: HealthResult) {
  // tenant_id equality lets the scan start at this camera in the (tenant_id, camera_id, checked_at) index.
  const recent = (await c.query(
    `SELECT count(*) FILTER (WHERE status <> 'online')::int AS failures
     FROM (SELECT status FROM camera_health WHERE tenant_id = $2 AND camera_id = $1 ORDER BY checked_at DESC LIMIT 4) h`,
    [cam.id, cam.tenant_id])).rows[0].failures as number;
  const next = nextStatus(r, cam.health_fail_streak, recent + (r.ok ? 0 : 1));
  const message = r.ok ? null : (r.message ?? (r.code && r.code in PROBE_MESSAGES ? PROBE_MESSAGES[r.code as ProbeErrorCode] : "Check failed"));
  await c.query(
    `INSERT INTO camera_health (tenant_id, camera_id, status, reachable, auth_ok, stream_ok, latency_ms, frame_rate, error_code, error_message)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [cam.tenant_id, cam.id, next.checkStatus,
     r.ok || !(r.code && REACHABILITY_CODES.has(r.code)), r.ok ? true : r.code === "auth_failed" ? false : null, r.ok,
     r.latencyMs ?? null, r.fps ?? null, r.ok ? null : r.code, message?.slice(0, 500) ?? null]);
  await c.query(
    `UPDATE cameras SET status = $2, stream_status = $3, health_fail_streak = $4, last_health_check_at = now(),
       last_connected_at = CASE WHEN $5 THEN now() ELSE last_connected_at END,
       last_error_code = $6, last_error_message = $7,
       video_codec = coalesce($8, video_codec),
       resolution = coalesce($9, resolution),
       fps = coalesce($10, fps)
     WHERE id = $1`,
    [cam.id, next.status, r.ok ? "available" : "unavailable", next.streak, r.ok, r.ok ? null : r.code, message?.slice(0, 500) ?? null,
     r.codec ?? null, r.width && r.height ? `${r.width}x${r.height}` : null, r.fps ?? null]);
  return next;
}
