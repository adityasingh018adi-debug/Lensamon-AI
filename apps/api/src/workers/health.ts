/**
 * Camera health jobs. Pure functions over injected dependencies, so they can be tested without
 * Redis; src/worker.ts schedules them with BullMQ.
 *
 *  sweep         every minute: queue a check per direct camera; mark cameras of silent Edge
 *                devices offline; every 5th run reconcile the media gateway; hourly prune history.
 *  checkCamera   probe one direct camera (re-resolving DNS through the SSRF guard), record the
 *                result, and re-point the gateway if the camera's address changed.
 */
import type { Db } from "../db.js";
import { SYSTEM_CONTEXT } from "../db.js";
import type { CameraNet } from "../app.js";
import type { CredentialVault } from "../security/credentials.js";
import type { Gateway } from "../media/gateway.js";
import { streamPath } from "../media/gateway.js";
import { healthFromProbe, loadCredentials, recordHealth, syncCameraToGateway, type CameraRow } from "../cameras/service.js";
import type { ProbeInput } from "../cameras/probe.js";

export type HealthDeps = { db: Db; vault: CredentialVault; gateway: Gateway; cameraNet: CameraNet; log?: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void } };

export const EDGE_SILENT_AFTER_SEC = 180;
export const HEALTH_RETENTION_DAYS = 30;

/** Direct cameras that are due a check (live tenants only). */
export async function dueDirectCameras(db: Db): Promise<string[]> {
  return db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(`
    SELECT cam.id FROM cameras cam JOIN tenants t ON t.id = cam.tenant_id
    WHERE cam.deleted_at IS NULL AND cam.connection_mode = 'direct' AND cam.host IS NOT NULL
      AND t.status = 'active' AND t.deleted_at IS NULL
      AND (cam.last_health_check_at IS NULL OR cam.last_health_check_at < now() - interval '50 seconds')
    ORDER BY cam.last_health_check_at NULLS FIRST`)).rows.map((r) => r.id as string));
}

/** Cameras behind an Edge device that stopped reporting are offline; say so once per minute. */
export async function markSilentEdgeCameras(db: Db): Promise<number> {
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    const cams = (await c.query(`
      SELECT cam.* FROM cameras cam
      JOIN edge_devices d ON d.id = cam.edge_device_id
      WHERE cam.deleted_at IS NULL AND cam.connection_mode = 'edge' AND d.status = 'active'
        AND (d.last_seen_at IS NULL OR d.last_seen_at < now() - make_interval(secs => $1))
        AND (cam.last_health_check_at IS NULL OR cam.last_health_check_at < now() - interval '50 seconds')
        AND cam.status <> 'not_configured'`, [EDGE_SILENT_AFTER_SEC])).rows as CameraRow[];
    for (const cam of cams) await recordHealth(c, cam, { ok: false, code: "edge_offline" });
    return cams.length;
  });
}

export async function checkCamera(deps: HealthDeps, cameraId: string): Promise<{ ok: boolean; code: string | null } | null> {
  const loaded = await deps.db.tx(SYSTEM_CONTEXT, async (c) => {
    const cam = (await c.query("SELECT * FROM cameras WHERE id = $1 AND deleted_at IS NULL AND connection_mode = 'direct'", [cameraId])).rows[0] as CameraRow | undefined;
    if (!cam) return null;
    return { cam, creds: await loadCredentials(c, deps.vault, cam.tenant_id, cam.id) };
  });
  if (!loaded) return null;
  const { cam, creds } = loaded;
  const report = await deps.cameraNet.probe({
    protocol: cam.protocol as ProbeInput["protocol"], host: cam.host!, rtspPort: cam.port ?? 554,
    path: cam.rtsp_path, subPath: null, onvifPort: cam.onvif_port, username: creds?.username, password: creds?.password, timeoutMs: 6000,
  }, { resolve: deps.cameraNet.resolve });
  await deps.db.tx(SYSTEM_CONTEXT, (c) => recordHealth(c, cam, healthFromProbe(report)));
  // Keeps the gateway pointed at the current, re-validated IP; a no-op when nothing changed.
  await syncCameraToGateway(deps.gateway, cam, creds, deps.cameraNet.resolve).catch((err) => deps.log?.warn({ err, cameraId }, "gateway sync failed"));
  return { ok: report.ok, code: report.code };
}

/** Makes the gateway's camera paths match the database: removes orphans, restores missing ones. */
export async function reconcileGateway(deps: HealthDeps): Promise<{ removed: number; synced: number }> {
  if (!deps.gateway.enabled) return { removed: 0, synced: 0 };
  const cams = await deps.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(`
    SELECT cam.* FROM cameras cam JOIN tenants t ON t.id = cam.tenant_id
    WHERE cam.deleted_at IS NULL AND cam.host IS NOT NULL AND t.status = 'active' AND t.deleted_at IS NULL`)).rows as CameraRow[]);
  const wanted = new Set<string>();
  let synced = 0;
  for (const cam of cams) {
    const creds = cam.connection_mode === "direct" ? await deps.db.tx(SYSTEM_CONTEXT, (c) => loadCredentials(c, deps.vault, cam.tenant_id, cam.id)) : null;
    const r = await syncCameraToGateway(deps.gateway, cam, creds, deps.cameraNet.resolve).catch(() => null);
    if (r?.ok) { r.paths.forEach((p) => wanted.add(p)); synced++; }
  }
  let removed = 0;
  for (const name of await deps.gateway.listConfiguredPaths("cam/")) {
    if (!wanted.has(name)) {
      // Suspended or deleted tenants and deleted cameras lose their streams here.
      await deps.gateway.kickReaders(name);
      await deps.gateway.deletePath(name);
      removed++;
    }
  }
  return { removed, synced };
}

export async function pruneHealth(db: Db): Promise<number> {
  return db.tx(SYSTEM_CONTEXT, async (c) =>
    (await c.query("DELETE FROM camera_health WHERE checked_at < now() - make_interval(days => $1)", [HEALTH_RETENTION_DAYS])).rowCount ?? 0);
}

export { streamPath };
