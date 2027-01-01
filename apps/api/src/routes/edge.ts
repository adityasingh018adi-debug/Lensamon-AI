/**
 * API for Lensmon Edge devices (on-site agents). Authenticated with a per-device bearer token,
 * never a user session. A device only ever sees and reports on the cameras assigned to it.
 *
 * The config endpoint returns camera credentials, because the device must log in to cameras on
 * the customer's LAN. That is the only place credentials leave the server, only over HTTPS in
 * production, and only to the enrolled device that owns the camera.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { DbContext } from "../db.js";
import { ANON_CONTEXT } from "../db.js";
import { audit } from "../lib/audit.js";
import { unauthorized, forbidden, badRequest, notFound } from "../lib/errors.js";
import { randomToken, sha256 } from "../security/tokens.js";
import { loadCredentials, recordHealth, syncCameraToGateway, type CameraRow } from "../cameras/service.js";
import { normaliseRtspPath } from "../cameras/templates.js";
import { streamPath } from "../media/gateway.js";
import type { ImagingResult } from "../cameras/imaging.js";
import { agentCanControl, finishCommand } from "./monitoring.js";
import { normaliseCode } from "./cameras.js";

type Device = { deviceId: string; tenantId: string; branchId: string };

const agentVersion = (req: FastifyRequest) => String(req.headers["x-agent-version"] ?? "").slice(0, 40) || null;

export default async function edgeRoutes(app: FastifyInstance) {
  const { db, vault, config, gateway } = app.deps;
  const ctx = (d: Device): DbContext => ({ tenantId: d.tenantId, userId: null, isPlatformAdmin: false });

  async function authDevice(req: FastifyRequest): Promise<Device> {
    const h = req.headers.authorization;
    if (!h?.startsWith("Bearer ")) throw unauthorized("Device token required");
    const row = (await db.tx(ANON_CONTEXT, (c) => c.query("SELECT * FROM edge_find_by_token($1)", [sha256(h.slice(7).trim())]))).rows[0];
    if (!row) throw unauthorized("Unknown or revoked device token", "device_unauthorized");
    if (!row.tenant_ok) throw forbidden("This company account is suspended.", "tenant_suspended");
    return { deviceId: row.device_id, tenantId: row.tenant_id, branchId: row.branch_id };
  }

  app.post("/enroll", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const b = z.object({
      code: z.string().trim().min(8).max(40),
      hostname: z.string().trim().max(120).optional(),
      agentVersion: z.string().trim().max(40).optional(),
    }).parse(req.body);
    const found = (await db.tx(ANON_CONTEXT, (c) => c.query("SELECT * FROM edge_find_enrollment($1)", [sha256(normaliseCode(b.code))]))).rows[0];
    if (!found) throw badRequest("This enrolment code is invalid or has expired. Create a new one in Lensmon AI under Cameras → Edge devices.", "invalid_enrollment_code");
    const token = `lmedge_${randomToken(32)}`;
    const d: Device = { deviceId: found.device_id, tenantId: found.tenant_id, branchId: "" };
    const device = await db.tx(ctx(d), async (c) => {
      const row = (await c.query(`UPDATE edge_devices SET token_hash = $2, status = 'active', enrollment_code_hash = NULL,
          enrollment_expires_at = NULL, hostname = $3, agent_version = $4, last_seen_at = now(), last_ip = $5
        WHERE id = $1 RETURNING id, name`, [d.deviceId, sha256(token), b.hostname ?? null, b.agentVersion ?? null, req.ip])).rows[0];
      await audit(c, { tenantId: d.tenantId, actorUserId: null, actorRole: "edge_device", action: "edge_device.enrolled",
        targetType: "edge_device", targetId: d.deviceId, ip: req.ip, userAgent: req.headers["user-agent"] ?? null, metadata: { hostname: b.hostname ?? null } });
      return row;
    });
    return { deviceId: device.id, name: device.name, deviceToken: token };
  });

  app.get("/config", async (req) => {
    const d = await authDevice(req);
    return db.tx(ctx(d), async (c) => {
      const dev = (await c.query(`UPDATE edge_devices SET last_seen_at = now(), last_ip = $2, agent_version = coalesce($3, agent_version)
        WHERE id = $1 RETURNING id, name`, [d.deviceId, req.ip, agentVersion(req)])).rows[0];
      const cams = (await c.query("SELECT * FROM cameras WHERE edge_device_id = $1 AND deleted_at IS NULL ORDER BY name", [d.deviceId])).rows as CameraRow[];
      const cameras = [];
      for (const cam of cams) {
        const creds = await loadCredentials(c, vault, d.tenantId, cam.id);
        cameras.push({
          id: cam.id, name: cam.name, protocol: cam.protocol, host: cam.host, rtspPort: cam.port ?? 554,
          rtspPath: cam.rtsp_path, rtspSubPath: cam.rtsp_sub_path, onvifPort: cam.onvif_port, rtspTransport: cam.rtsp_transport,
          username: creds?.username ?? null, password: creds?.password ?? null,
          publish: { main: streamPath(cam.id, "main"), sub: streamPath(cam.id, "sub") },
        });
      }
      return {
        device: dev,
        pollSeconds: 30,
        healthSeconds: 60,
        liveVideo: gateway.enabled,
        gateway: { rtspUrl: config.MEDIA_RTSP_INGEST_URL, user: "edge" },
        cameras,
      };
    });
  });

  /** Which full-quality streams viewers want now (polled every few seconds; cheap). */
  app.get("/demand", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const d = await authDevice(req);
    const rows = await db.tx(ctx(d), async (c) => (await c.query(
      "SELECT id, (main_wanted_until > now()) AS requested FROM cameras WHERE edge_device_id = $1 AND deleted_at IS NULL", [d.deviceId])).rows);
    const main: string[] = [];
    for (const r of rows) {
      if (r.requested) { main.push(r.id); continue; }
      // Still being watched? Keep relaying while the gateway has readers.
      const rt = await gateway.getPath(streamPath(r.id, "main")).catch(() => null);
      if (rt && rt.readerCount > 0) main.push(r.id);
    }
    // Picture settings someone asked to read or change; each is handed out once, and an old one is never run late.
    const commands = agentCanControl(agentVersion(req)) ? await db.tx(ctx(d), async (c) => (await c.query(`UPDATE camera_commands k SET status = 'sent' FROM cameras cam
      WHERE cam.id = k.camera_id AND cam.edge_device_id = $1 AND cam.deleted_at IS NULL AND k.edge_device_id = $1 AND k.status = 'pending' AND k.created_at > now() - interval '45 seconds'
      RETURNING k.id, k.camera_id AS "cameraId", k.change`, [d.deviceId])).rows) : [];
    return { main, commands };
  });

  const range = z.object({ min: z.number(), max: z.number() }), words = z.array(z.string().max(20)).max(10);
  const values = z.object({ brightness: z.number(), contrast: z.number(), exposure: z.string().max(20), exposureTime: z.number(), wdr: z.string().max(20), wdrLevel: z.number(), irCut: z.string().max(20) }).partial();
  const resultBody = z.union([
    z.object({ ok: z.literal(true), before: values, after: values.nullable(), options: z.object({ brightness: range, contrast: range, exposure: words, exposureTime: range, wdr: words, wdrLevel: range, irCut: words }).partial() }),
    z.object({ ok: z.literal(false), code: z.enum(["auth_failed", "not_supported", "not_found", "out_of_range", "unreachable", "refused"]), message: z.string().max(300) }),
  ]);
  app.post("/commands/:id", async (req) => {
    const d = await authDevice(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const r = resultBody.parse(req.body);
    return db.tx(ctx(d), async (c) => {
      const mine = await c.query("SELECT 1 FROM camera_commands WHERE id = $1 AND edge_device_id = $2", [id, d.deviceId]);
      if (!mine.rowCount) throw notFound("Not found");
      await finishCommand(c, id, r as ImagingResult);
      return { ok: true };
    });
  });

  const healthBody = z.object({
    results: z.array(z.object({
      cameraId: z.string().uuid(),
      ok: z.boolean(),
      code: z.string().max(40).nullable().optional(),
      message: z.string().max(500).nullable().optional(),
      latencyMs: z.number().int().min(0).max(120000).nullable().optional(),
      codec: z.string().max(20).nullable().optional(),
      width: z.number().int().min(1).max(16384).nullable().optional(),
      height: z.number().int().min(1).max(16384).nullable().optional(),
      fps: z.number().min(0).max(240).nullable().optional(),
      mainPath: z.string().max(300).nullable().optional(),
      subPath: z.string().max(300).nullable().optional(),
      publishing: z.boolean().optional(),
    })).max(500),
  });

  app.post("/health", async (req) => {
    const d = await authDevice(req);
    const { results } = healthBody.parse(req.body);
    const resync: string[] = [];
    const accepted = await db.tx(ctx(d), async (c) => {
      await c.query("UPDATE edge_devices SET last_seen_at = now(), last_ip = $2 WHERE id = $1", [d.deviceId, req.ip]);
      let n = 0;
      for (const r of results) {
        const cam = (await c.query("SELECT * FROM cameras WHERE id = $1 AND edge_device_id = $2 AND deleted_at IS NULL", [r.cameraId, d.deviceId])).rows[0] as CameraRow | undefined;
        if (!cam) continue; // not this device's camera: ignore silently
        await recordHealth(c, cam, { ok: r.ok, code: r.ok ? null : (r.code ?? "error"), message: r.message, latencyMs: r.latencyMs,
          codec: r.codec, width: r.width, height: r.height, fps: r.fps });
        // ONVIF cameras discover their stream paths on site; remember them.
        if (r.ok && cam.protocol === "onvif") {
          const main = r.mainPath ? normaliseRtspPath(r.mainPath) : null;
          const sub = r.subPath ? normaliseRtspPath(r.subPath) : null;
          if ((main && main !== cam.rtsp_path) || (sub ?? null) !== (cam.rtsp_sub_path ?? null)) {
            await c.query("UPDATE cameras SET rtsp_path = coalesce($2, rtsp_path), rtsp_sub_path = $3 WHERE id = $1", [cam.id, main, sub]);
            resync.push(cam.id);
          }
        }
        n++;
      }
      return n;
    });
    for (const id of resync) {
      await db.tx(ctx(d), async (c) => {
        const cam = (await c.query("SELECT * FROM cameras WHERE id = $1", [id])).rows[0];
        if (cam) await syncCameraToGateway(gateway, cam, null);
      }).catch((err) => req.log.warn({ err }, "gateway sync after edge report failed"));
    }
    return { accepted };
  });
}
