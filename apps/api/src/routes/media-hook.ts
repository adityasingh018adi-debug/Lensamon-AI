/**
 * MediaMTX calls this before every read (a viewer opening a stream), publish (an Edge device
 * pushing a camera) or API call. Nothing is allowed by default.
 *
 * - read:    a valid playback token for exactly this path, issued to a user who still has access
 * - read:    user "ai" + AI_SERVICE_TOKEN, only for cameras with AI analysis turned on
 * - publish: user "edge" + the device token of the Edge device that owns this camera
 * - api:     the internal API service credentials
 *
 * Only reachable with MEDIA_HOOK_SECRET (?key=...). Keep /api/internal/* off the public proxy.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { SYSTEM_CONTEXT } from "../db.js";
import { parseStreamPath } from "../media/gateway.js";
import { verifyPlayback } from "../media/tokens.js";
import { safeEqual, sha256 } from "../security/tokens.js";

const body = z.object({
  ip: z.string().max(64).optional().default(""),
  user: z.string().max(256).optional().default(""),
  password: z.string().max(2048).optional().default(""),
  token: z.string().max(2048).optional().default(""),
  action: z.string().max(32),
  path: z.string().max(300).optional().default(""),
  protocol: z.string().max(32).optional().default(""),
}).passthrough();

export default async function mediaHookRoutes(app: FastifyInstance) {
  const { db, config } = app.deps;

  app.post("/auth", { config: { rateLimit: false } }, async (req, reply) => {
    const key = (req.query as Record<string, unknown>)?.key;
    if (!config.MEDIA_HOOK_SECRET || typeof key !== "string" || !safeEqual(key, config.MEDIA_HOOK_SECRET)) {
      return reply.status(401).send();
    }
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send();
    const b = parsed.data;
    const deny = (why: string) => { req.log.info({ action: b.action, path: b.path, protocol: b.protocol, ip: b.ip, why }, "media access denied"); return reply.status(403).send(); };

    const isService = !!config.MEDIAMTX_API_PASSWORD && b.user === config.MEDIAMTX_API_USER && safeEqual(b.password, config.MEDIAMTX_API_PASSWORD);

    if (b.action === "api" || b.action === "metrics") return isService ? reply.status(200).send() : deny("not service");

    const target = parseStreamPath(b.path);
    if (!target) return deny("unknown path");

    if (b.action === "read") {
      if (isService) return reply.status(200).send(); // health worker reading through the gateway
      if (b.user === "ai") {
        // AI inference service: only cameras whose owner turned AI on, in an active tenant.
        if (!config.AI_SERVICE_TOKEN || !b.password || !safeEqual(b.password, config.AI_SERVICE_TOKEN)) return deny("bad ai token");
        const ok = await db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(`
          SELECT 1 FROM cameras cam JOIN tenants t ON t.id = cam.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
          WHERE cam.id = $1 AND cam.ai_enabled AND cam.deleted_at IS NULL`, [target.cameraId])).rowCount);
        return ok ? reply.status(200).send() : deny("ai not enabled for camera");
      }
      if (!config.MEDIA_TOKEN_SECRET) return deny("no token secret");
      const claims = verifyPlayback(config.MEDIA_TOKEN_SECRET, b.token, b.path);
      if (!claims) return deny("bad token");
      // Re-check access at session start: camera live, tenant active, user active, viewer still granted.
      const ok = await db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(`
        SELECT 1 FROM cameras cam
        JOIN tenants t ON t.id = cam.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
        JOIN tenant_users u ON u.id = $3 AND u.tenant_id = cam.tenant_id AND u.status = 'active' AND u.deleted_at IS NULL
        WHERE cam.id = $1 AND cam.tenant_id = $2 AND cam.deleted_at IS NULL
          AND (u.role = 'client_admin' OR u.extra_permissions ? 'cameras.manage'
               OR EXISTS (SELECT 1 FROM user_visible_cameras g WHERE g.user_id = u.id AND g.camera_id = cam.id))`,
        [target.cameraId, claims.t, claims.u])).rowCount);
      if (!ok) return deny("access revoked");
      return reply.status(200).send({ expireAt: new Date(claims.sx * 1000).toISOString() });
    }

    if (b.action === "publish") {
      if (b.user !== "edge" || !b.password) return deny("not an edge device");
      const allowed = await db.tx(SYSTEM_CONTEXT, async (c) => {
        const d = (await c.query("SELECT * FROM edge_find_by_token($1)", [sha256(b.password)])).rows[0];
        if (!d || !d.tenant_ok) return false;
        return !!(await c.query(
          "SELECT 1 FROM cameras WHERE id = $1 AND tenant_id = $2 AND edge_device_id = $3 AND connection_mode = 'edge' AND deleted_at IS NULL",
          [target.cameraId, d.tenant_id, d.device_id])).rowCount;
      });
      return allowed ? reply.status(200).send() : deny("device does not own camera");
    }

    return deny("action not allowed");
  });
}
