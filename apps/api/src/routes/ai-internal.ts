/**
 * Internal API for the AI inference service (private network; Bearer AI_SERVICE_TOKEN).
 * Never proxied by the web app (/api/internal/* is excluded) and must not be exposed publicly.
 *
 *   POST /models        register the model the service runs (licence must be on the allow-list)
 *   GET  /assignments   AI-enabled cameras with their active, plan-allowed rules and zones
 *   GET  /references/:zoneId   the approved photo of an area-check zone
 *   POST /status        per-camera analysis status
 *   POST /clips/:id, /clips/:id/failed   the ten-second clip of a new alert, or why there is none
 *   POST /events        a rule trigger, with an evidence snapshot -> alert grouping + notifications
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { SYSTEM_CONTEXT, type DbContext } from "../db.js";
import { allowedRuleTypes, emailAlertsAllowed } from "../ai/plan.js";
import { ownClothingRule, passedClothing } from "../ai/clothing.js";
import { failClip, isMp4, MAX_CLIP_BYTES, saveClip } from "../alerts/clips.js";
import { qualitySchema, saveQuality } from "../cameras/quality.js";
import { ingestEvent } from "../alerts/service.js";
import { HttpError } from "../lib/errors.js";
import { safeEqual } from "../security/tokens.js";
import { streamPath } from "../media/gateway.js";

const MAX_SNAPSHOT = 1_500_000;

const modelBody = z.object({
  name: z.string().min(1).max(80),
  version: z.string().min(1).max(40),
  licence: z.enum(["Apache-2.0", "MIT", "BSD-3-Clause", "Proprietary-Owned", "Commercial-Licensed"]),
  task: z.enum(["detection", "classification", "classical_cv"]),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional().nullable(),
  sourceUrl: z.string().url().max(500).optional().nullable(),
  labels: z.array(z.string().max(40)).max(200).default([]),
});

const statusBody = z.object({
  cameras: z.array(z.object({
    id: z.string().uuid(),
    status: z.enum(["active", "error"]),
    message: z.string().max(300).nullable().optional(),
    fps: z.number().min(0).max(100).nullable().optional(),
    inferenceMs: z.number().min(0).max(100000).nullable().optional(),
    quality: qualitySchema.nullable().optional(),
    frames: z.number().int().min(0).max(10_000_000).optional(), // frames analysed since the last report
  })).max(2000),
});

const eventBody = z.object({
  eventId: z.string().uuid(),
  cameraId: z.string().uuid(),
  ruleId: z.string().uuid(),
  detectionType: z.string().max(30),
  label: z.string().max(40).nullable().optional(),
  confidence: z.number().min(0).max(1),
  bbox: z.array(z.number().min(0).max(1)).length(4).nullable().optional(),
  objectCount: z.number().int().min(0).max(1000).default(1),
  trackId: z.number().int().nullable().optional(),
  message: z.string().min(1).max(500),
  frameTs: z.string().datetime({ offset: true }),
  inferenceMs: z.number().min(0).max(100000).nullable().optional(),
  modelId: z.string().uuid().nullable().optional(),
  snapshotJpeg: z.string().max(MAX_SNAPSHOT * 1.4).nullable().optional(),
});

export default async function aiInternalRoutes(app: FastifyInstance) {
  const { db, config, settings } = app.deps;

  app.addHook("onRequest", async (req: FastifyRequest, reply) => {
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!config.AI_SERVICE_TOKEN || !token || !safeEqual(token, config.AI_SERVICE_TOKEN)) {
      return reply.status(401).send({ error: { code: "unauthorised", message: "Invalid AI service token" } });
    }
  });

  app.post("/models", { config: { rateLimit: false } }, async (req) => {
    const b = modelBody.parse(req.body);
    const id = await db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
      `INSERT INTO ai_models (name, version, task, licence, sha256, source_url, labels, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true)
       ON CONFLICT (name, version) DO UPDATE SET task = EXCLUDED.task, licence = EXCLUDED.licence, sha256 = EXCLUDED.sha256,
         source_url = EXCLUDED.source_url, labels = EXCLUDED.labels, is_active = true
       RETURNING id`,
      [b.name, b.version, b.task, b.licence, b.sha256 ?? null, b.sourceUrl ?? null, JSON.stringify(b.labels)])).rows[0].id);
    return { modelId: id };
  });

  app.get("/assignments", { config: { rateLimit: false } }, async () => {
    return db.tx(SYSTEM_CONTEXT, async (c) => {
      const cams = (await c.query(`
        SELECT cam.id, cam.tenant_id, cam.name, cam.rtsp_sub_path, cam.ai_quality, p.features, coalesce(ev.clips_on, true) AS clips
        FROM cameras cam LEFT JOIN evidence_settings ev ON ev.tenant_id = cam.tenant_id
        JOIN tenants t ON t.id = cam.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
        JOIN current_subscriptions s ON s.tenant_id = cam.tenant_id
        JOIN subscription_plans p ON p.id = s.plan_id
        WHERE cam.ai_enabled AND cam.deleted_at IS NULL AND s.effective_status IN ('active', 'trialing', 'past_due')
        ORDER BY cam.created_at`)).rows;
      if (!cams.length) return { generatedAt: new Date().toISOString(), cameras: [] };
      const ids = cams.map((x) => x.id);
      const rules = (await c.query(`
        SELECT r.id, r.camera_id, r.name, r.detection_type, r.object_classes, r.confidence_threshold, r.min_duration_sec,
               r.cooldown_sec, r.schedule, r.params, r.tenant_id,
               NOT EXISTS (SELECT 1 FROM ai_modules m WHERE m.code = r.detection_type AND m.status <> 'released') AS released, z.id AS zone_id, z.name AS zone_name, z.polygon AS zone_polygon, ref.version AS reference
        FROM ai_rules r LEFT JOIN detection_zones z ON z.id = r.zone_id LEFT JOIN zone_references ref ON ref.zone_id = z.id
        WHERE r.camera_id = ANY($1) AND r.is_enabled AND r.deleted_at IS NULL
        ORDER BY r.created_at`, [ids])).rows;
      // Clothing checks each company taught itself, and only those that passed their test.
      const taught = new Map<string, Map<string, unknown>>();
      if (rules.some((r) => r.detection_type === "ppe")) {
        for (const m of (await c.query("SELECT tenant_id, item, weights FROM clothing_models WHERE passed AND tenant_id = ANY($1)", [[...new Set(cams.map((x) => x.tenant_id))]])).rows) {
          if (!taught.has(m.tenant_id)) taught.set(m.tenant_id, new Map());
          taught.get(m.tenant_id)!.set(m.item, m.weights);
        }
      }
      const excl = (await c.query(
        "SELECT camera_id, polygon FROM detection_zones WHERE camera_id = ANY($1) AND kind = 'exclude'", [ids])).rows;
      return {
        generatedAt: new Date().toISOString(),
        cameras: cams.map((cam) => {
          const allowed = new Set(allowedRuleTypes(cam.features));
          const own = taught.get(cam.tenant_id) ?? new Map<string, unknown>();
          const mine = (r: (typeof rules)[number]) => allowed.has("person") && ownClothingRule(r.detection_type, r.params, own);
          return {
            id: cam.id, tenantId: cam.tenant_id, name: cam.name,
            streamPath: streamPath(cam.id, cam.rtsp_sub_path ? "sub" : "main"),
            quality: cam.ai_quality, clips: cam.clips,
            excludeZones: excl.filter((z) => z.camera_id === cam.id).map((z) => z.polygon),
            rules: rules.filter((r) => r.camera_id === cam.id && (mine(r) || (r.released && allowed.has(r.detection_type)))).map((r) => ({
              id: r.id, name: r.name, type: r.detection_type, classes: r.object_classes.length ? r.object_classes : undefined,
              confidence: Number(r.confidence_threshold), minDurationSec: r.min_duration_sec, cooldownSec: r.cooldown_sec,
              schedule: r.schedule, params: r.params, reference: r.detection_type === "area_check" ? r.reference : undefined,
              clothing: mine(r) ? Object.fromEntries(r.params.ppeItems.map((i: string) => [i, own.get(i)])) : undefined,
              zone: r.zone_id ? { id: r.zone_id, name: r.zone_name, polygon: r.zone_polygon } : null,
            })),
          };
        }).filter((cam) => cam.rules.length > 0),
      };
    });
  });

  /** The approved photo of an area, for zones that an active area check on an analysed camera uses. */
  app.get("/references/:zoneId", { config: { rateLimit: false } }, async (req, reply) => {
    const { zoneId } = z.object({ zoneId: z.string().uuid() }).parse(req.params);
    const ref = await db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(`
      SELECT ref.jpeg FROM zone_references ref WHERE ref.zone_id = $1 AND EXISTS (
        SELECT 1 FROM ai_rules r JOIN cameras cam ON cam.id = r.camera_id AND cam.ai_enabled AND cam.deleted_at IS NULL
        WHERE r.zone_id = ref.zone_id AND r.detection_type = 'area_check' AND r.is_enabled AND r.deleted_at IS NULL)`, [zoneId])).rows[0]);
    if (!ref) throw new HttpError(404, "not_found", "No approved photo for this area");
    return reply.type("image/jpeg").header("cache-control", "no-store").send(ref.jpeg);
  });

  app.post("/status", { config: { rateLimit: false } }, async (req) => {
    const b = statusBody.parse(req.body);
    await db.tx(SYSTEM_CONTEXT, async (c) => {
      for (const s of b.cameras) {
        await c.query(
          `UPDATE cameras SET ai_status = $2, ai_status_message = $3, ai_fps = $4, ai_last_seen_at = now()
           WHERE id = $1 AND ai_enabled AND deleted_at IS NULL`,
          [s.id, s.status, s.status === "error" ? (s.message ?? "Analysis error") : null, s.fps ?? null]);
        if (s.quality) await saveQuality(c, s.id, s.quality, "video");
        if (s.frames) {
          // Daily usage rollup (India day), shown on dashboards; real counts from the AI service only.
          await c.query(
            `INSERT INTO usage_records (tenant_id, day, metric, quantity)
             SELECT tenant_id, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'ai_frames', $2 FROM cameras WHERE id = $1 AND ai_enabled AND deleted_at IS NULL
             ON CONFLICT (tenant_id, day, metric) DO UPDATE SET quantity = usage_records.quantity + EXCLUDED.quantity`, [s.id, s.frames]);
        }
      }
    });
    return { ok: true };
  });

  app.addContentTypeParser("video/mp4", { parseAs: "buffer", bodyLimit: MAX_CLIP_BYTES }, (_req, body, done) => done(null, body));
  app.post("/clips/:id", { config: { rateLimit: false }, bodyLimit: MAX_CLIP_BYTES }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const q = z.object({ startedAt: z.coerce.number().min(1.6e9).max(1e11), seconds: z.coerce.number().min(1).max(20) }).parse(req.query);
    if (!Buffer.isBuffer(req.body) || !isMp4(req.body)) throw new HttpError(400, "bad_clip", "The clip must be an MP4 video");
    if ((await saveClip(db, app.deps.objects, id, req.body, { startedAt: new Date(q.startedAt * 1000), seconds: q.seconds })) === "gone") throw new HttpError(404, "not_found", "This alert no longer exists");
    return { ok: true };
  });
  app.post("/clips/:id/failed", { config: { rateLimit: false } }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await failClip(db, id, z.object({ reason: z.string().min(1).max(200) }).parse(req.body).reason);
    return { ok: true };
  });

  app.post("/events", { config: { rateLimit: false }, bodyLimit: 3 * 1024 * 1024 }, async (req, reply) => {
    const b = eventBody.parse(req.body);
    let snapshot: Buffer | null = null;
    if (b.snapshotJpeg) {
      snapshot = Buffer.from(b.snapshotJpeg, "base64");
      if (snapshot.length > MAX_SNAPSHOT || snapshot[0] !== 0xff || snapshot[1] !== 0xd8) throw new HttpError(400, "bad_snapshot", "Snapshot must be a JPEG under 1.5 MB");
    }
    // Find the camera's tenant first, then work in that tenant's context (RLS applies). Two steps on
    // purpose: current_subscriptions is a DISTINCT ON view, which is only cheap when filtered by a known tenant id.
    const owner = await db.tx(SYSTEM_CONTEXT, async (c) => {
      const cam = (await c.query(`
        SELECT cam.tenant_id FROM cameras cam JOIN tenants t ON t.id = cam.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
        WHERE cam.id = $1 AND cam.ai_enabled AND cam.deleted_at IS NULL`, [b.cameraId])).rows[0];
      if (!cam) return null;
      return (await c.query(`
        SELECT cs.tenant_id, p.features FROM current_subscriptions cs JOIN subscription_plans p ON p.id = cs.plan_id
        WHERE cs.tenant_id = $1 AND cs.effective_status IN ('active', 'trialing', 'past_due')`, [cam.tenant_id])).rows[0] ?? null;
    });
    if (!owner) return reply.status(409).send({ error: { code: "camera_not_analysed", message: "Camera is not enabled for AI analysis" } });

    const s = await settings.get();
    const ctx: DbContext = { tenantId: owner.tenant_id, userId: null, isPlatformAdmin: false };
    const result = await db.tx(ctx, async (c) => {
      const cam = (await c.query(
        `SELECT cam.id, cam.tenant_id, cam.name, cam.branch_id, br.name AS branch_name
         FROM cameras cam JOIN branches br ON br.id = cam.branch_id WHERE cam.id = $1`, [b.cameraId])).rows[0];
      const rule = (await c.query(
        `SELECT id, name, detection_type, priority, notify_channels, params FROM ai_rules
         WHERE id = $1 AND camera_id = $2 AND is_enabled AND deleted_at IS NULL`, [b.ruleId, b.cameraId])).rows[0];
      if (!cam || !rule) return null;
      const types = allowedRuleTypes(owner.features);
      const own = types.includes("person") && ownClothingRule(rule.detection_type, rule.params, await passedClothing(c));
      if (!own && !types.includes(rule.detection_type)) return null;
      return ingestEvent(c, cam, rule, {
        eventId: b.eventId, cameraId: b.cameraId, ruleId: b.ruleId, detectionType: rule.detection_type, label: b.label ?? null,
        confidence: b.confidence, bbox: b.bbox ?? null, objectCount: b.objectCount, trackId: b.trackId ?? null, message: b.message,
        frameTs: new Date(b.frameTs), inferenceMs: b.inferenceMs == null ? null : Math.round(b.inferenceMs), modelId: b.modelId ?? null, snapshot,
      }, {
        groupingMinutes: s["alerts.grouping_window_minutes"], snapshotDays: s["evidence.default_snapshot_retention_days"],
        emailAllowed: emailAlertsAllowed(owner.features), appOrigin: config.APP_ORIGIN, objects: app.deps.objects,
      });
    });
    if (!result) return reply.status(409).send({ error: { code: "rule_inactive", message: "Rule was removed, disabled or is not in the plan" } });
    return result;
  });
}
