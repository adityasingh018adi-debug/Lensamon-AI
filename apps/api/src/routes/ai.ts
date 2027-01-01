/**
 * Client AI and alerts API (prefix /api/tenant):
 *   AI set-up per camera (on/off, zones, rules)  -> cameras.manage
 *   Alerts centre (list, detail, actions)       -> alerts.view to read (visible cameras only),
 *                                                  alerts.manage to act
 *   In-app notifications and email preference   -> the signed-in user
 *   Evidence snapshots                          -> visible cameras only
 * Tenant comes only from the session; RLS scopes every query.
 */
import { parsePatch } from "../lib/patch.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { dbContext, requireAuth, requireTenantPermission, type Auth } from "../auth/context.js";
import { alertRef, assignablePeople, assignAlert } from "../alerts/service.js";
import { toCsv } from "../reports/export.js";
import { RULE_TYPES, tenantAiPlan } from "../ai/plan.js";
import { RULE_DEFAULTS, ruleSchema, TYPE_LABEL, zoneSchema, type RuleInput } from "../ai/rules.js";
import { seenText, verdict } from "../ai/check.js";
import { CLIP_JOIN, CLIP_SQL } from "../alerts/clips.js";
import { MIN_MARKS, ruleAccuracy } from "../ai/accuracy.js";
import { ownClothingRule, passedClothing } from "../ai/clothing.js";
import { SYSTEM_CONTEXT } from "../db.js";
import { streamPath } from "../media/gateway.js";
import { isModuleType, moduleStatuses, MODULE_TYPES, parseResolution, PLACEMENT_ROLES, suitability } from "../ai/modules.js";
import { notificationHref } from "../push/service.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../lib/errors.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
/** Names of the rules made by "Start AI on all cameras"; pressing it again updates these and leaves other rules alone. */
const STARTER_PERSON = "Person seen (all cameras)";
const STARTER_TAMPER = "Camera covered or moved (all cameras)";
const ACTIVE = ["open", "notified", "acknowledged", "under_review"];

const RULE_COLS = `r.id, r.camera_id, r.zone_id, r.name, r.detection_type, r.object_classes, r.confidence_threshold::float AS confidence_threshold,
  r.schedule, r.min_duration_sec, r.cooldown_sec, r.priority, r.notify_channels, r.params, r.is_enabled, r.created_at, r.updated_at`;

export default async function aiRoutes(app: FastifyInstance) {
  const { db, config, mailer } = app.deps;

  app.addHook("preHandler", async (req) => {
    const a = requireAuth(req);
    if (!a.tenantId || a.role === "super_admin") throw forbidden("This area is only available inside a client account");
  });

  const meta = (req: FastifyRequest, a: Auth) => ({
    tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
  });
  // Same rule as cameras: camera managers see every camera, everyone else only cameras granted to them.
  // a.userId comes from the server-side session, never from input.
  const visible = (a: Auth, col: string) =>
    !a.permissions.has("cameras.manage") ? `AND ${col} IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = '${a.userId}'::uuid)` : "";
  const snapUrl = (key: string | null) => (key ? `/api/tenant/media/${key}` : null);

  async function camera(c: pg.PoolClient, id: string) {
    const cam = (await c.query(
      `SELECT id, name, branch_id, ai_enabled, ai_status, ai_status_message, ai_last_seen_at, ai_fps::float AS ai_fps, ai_quality, rtsp_sub_path IS NOT NULL AS has_sub
       FROM cameras WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!cam) throw notFound("Camera not found");
    return cam;
  }

  /** One picture from the same stream the AI service reads. The address holds the gateway login, so it is never logged or returned. */
  async function livePhoto(req: FastifyRequest, id: string, hasSub: boolean): Promise<Buffer | null> {
    const url = `${config.MEDIA_RTSP_READ_URL.replace("://", `://${encodeURIComponent(config.MEDIAMTX_API_USER)}:${encodeURIComponent(config.MEDIAMTX_API_PASSWORD ?? "")}@`).replace(/\/$/, "")}/${streamPath(id, hasSub ? "sub" : "main")}`;
    return app.deps.grab(url, 20_000).catch((e) => { req.log.warn({ camera: id, err: (e as Error).message }, "no picture from camera"); return null; });
  }

  /**
   * AI results for the live view: newest boxes, zones and their state, for cameras this user may see.
   * Polled about once a second while the page is open; numbers only, nothing is stored.
   */
  app.get("/ai/live", { config: { rateLimit: { max: 1200, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "cameras.view");
    const ids = z.string().max(16 * 37).transform((s) => [...new Set(s.split(","))]).pipe(z.array(uuid).min(1).max(16)).parse((req.query as { cameras?: string }).cameras ?? "");
    const { plan, cams, zones } = await db.tx(dbContext(a), async (c) => ({
      plan: await tenantAiPlan(c),
      cams: (await c.query(`
        SELECT cam.id, cam.ai_enabled, cam.ai_status, cam.ai_last_seen_at,
               (SELECT array_agg(DISTINCT r.detection_type) FROM ai_rules r WHERE r.camera_id = cam.id AND r.is_enabled AND r.deleted_at IS NULL) AS types
        FROM cameras cam WHERE cam.id = ANY($1) AND cam.deleted_at IS NULL ${visible(a, "cam.id")}`, [ids])).rows,
      zones: (await c.query(`
        SELECT r.id AS rule_id, r.name AS rule_name, r.camera_id, r.detection_type, r.params->>'mode' AS mode, r.params->>'countMode' AS count_mode, z.name, z.polygon
        FROM ai_rules r JOIN detection_zones z ON z.id = r.zone_id JOIN cameras cam ON cam.id = r.camera_id
        WHERE r.camera_id = ANY($1) AND r.is_enabled AND r.deleted_at IS NULL ${visible(a, "r.camera_id")} ORDER BY r.created_at`, [ids])).rows,
    }));
    const on = plan.active ? cams.filter((x) => x.ai_enabled) : [];
    const live = on.length && app.deps.liveBoxes
      ? await app.deps.liveBoxes(on.map((x) => x.id)).catch((e) => { req.log.warn({ err: (e as Error).message }, "live boxes unavailable"); return null; }) : null;
    return reply.header("cache-control", "no-store").send({
      cameras: Object.fromEntries(cams.map((cam) => {
        const works = ((cam.types ?? []) as string[]).some((t) => (plan.types as string[]).includes(t));
        const frame = cam.ai_enabled && works ? live?.[cam.id] : undefined;
        const fresh = !!frame && frame.ageSec < 10;
        const state = !plan.active || !cam.ai_enabled ? "off" : !works ? "no_rules" : fresh ? "on"
          : cam.ai_status === "pending" ? "starting" : "problem";
        const byRule = new Map((fresh ? frame!.zones : []).map((x) => [x.ruleId, x]));
        return [cam.id, {
          state, looksForPeople: fresh && frame!.looksForPeople, detections: fresh ? frame!.detections : [],
          zones: !cam.ai_enabled ? [] : zones.filter((x) => x.camera_id === cam.id && (plan.types as string[]).includes(x.detection_type)).map((x) => {
            const f = byRule.get(x.rule_id);
            return { ruleId: x.rule_id, rule: x.rule_name, type: x.detection_type, mode: x.mode, name: x.name, polygon: x.polygon,
              alert: !!f?.holding || f?.state === "changed", state: f?.state ?? null, changed: f?.changed ?? null, people: f?.people ?? null, countMode: x.count_mode, boxes: f?.boxes ?? [] };
          }),
        }];
      })),
    });
  });

  /** Approves how an area should look: takes one photo now, refused while a person is in the area. */
  app.post("/zones/:id/reference", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const s = await db.tx(dbContext(a), async (c) => {
      const zone = (await c.query("SELECT id, camera_id, kind, polygon FROM detection_zones WHERE id = $1", [id])).rows[0];
      if (!zone) throw notFound("Zone not found");
      if (zone.kind !== "include") throw badRequest("Ignored areas are not checked, so they need no photo", "bad_zone");
      const plan = await tenantAiPlan(c);
      if (!plan.types.includes("area_check")) throw forbidden(`${TYPE_LABEL.area_check} is not included in your plan.`, "rule_type_not_in_plan");
      return { zone, cam: await camera(c, zone.camera_id) };
    });
    if (!config.MEDIA_GATEWAY_ENABLED) throw new HttpError(503, "live_video_unavailable", "Live video is not enabled on this Lensmon AI installation yet.");
    const photo = await livePhoto(req, s.cam.id, s.cam.has_sub);
    if (!photo) throw new HttpError(502, "no_video", "The camera did not send a picture just now. Check that it is online and try again.");
    const people = app.deps.detect ? await app.deps.detect(photo).catch(() => []) : [];
    const poly = s.zone.polygon as [number, number][];
    const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
    const inArea = people.some(({ label, confidence, box: [x1, y1, x2, y2] }) => label === "person" && confidence >= 0.3
      && x1 < Math.max(...xs) && x2 > Math.min(...xs) && y1 < Math.max(...ys) && y2 > Math.min(...ys));
    if (inArea) throw conflict("A person is in or near the area. Take the photo when nobody is there.", "person_in_area");
    return db.tx(dbContext(a), async (c) => {
      const r = (await c.query(
        `INSERT INTO zone_references (zone_id, tenant_id, jpeg, taken_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (zone_id) DO UPDATE SET jpeg = EXCLUDED.jpeg, taken_by = EXCLUDED.taken_by, taken_at = now(), version = gen_random_uuid()
         RETURNING taken_at`, [id, a.tenantId, photo, a.userId])).rows[0];
      await audit(c, { ...meta(req, a), action: "zone.reference_taken", targetType: "camera", targetId: s.cam.id, metadata: { zoneId: id } });
      return { takenAt: r.taken_at };
    });
  });

  app.get("/zones/:id/reference", async (req, reply) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const r = await db.tx(dbContext(a), async (c) => (await c.query("SELECT jpeg FROM zone_references WHERE zone_id = $1", [id])).rows[0]);
    if (!r) throw notFound("No approved photo yet");
    return reply.type("image/jpeg").header("cache-control", "private, no-store").send(r.jpeg);
  });

  // ------------------------------------------------------------------ AI overview + per-camera set-up
  app.get("/ai/overview", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    return db.tx(dbContext(a), async (c) => {
      const plan = await tenantAiPlan(c);
      const cameras = (await c.query(`
        SELECT cam.id, cam.name, b.name AS branch_name, cam.status, cam.ai_enabled, cam.ai_status, cam.ai_status_message, cam.ai_last_seen_at,
               (SELECT count(*)::int FROM ai_rules r WHERE r.camera_id = cam.id AND r.deleted_at IS NULL AND r.is_enabled) AS active_rules,
               (SELECT count(*)::int FROM ai_rules r JOIN zone_references z ON z.zone_id = r.zone_id WHERE r.camera_id = cam.id AND r.deleted_at IS NULL AND r.is_enabled AND r.detection_type = 'area_check') AS area_checks,
               (SELECT count(*)::int FROM alerts al WHERE al.camera_id = cam.id AND al.first_seen_at > now() - interval '7 days') AS alerts_7d
        FROM cameras cam JOIN branches b ON b.id = cam.branch_id WHERE cam.deleted_at IS NULL ORDER BY b.name, cam.name`)).rows;
      const model = (await c.query(`SELECT name, version, licence FROM ai_models WHERE task = 'detection' AND is_active ORDER BY created_at DESC LIMIT 1`)).rows[0] ?? null;
      const s = (await c.query(`SELECT schedule, notify_channels FROM ai_rules WHERE name = $1 AND detection_type = 'person' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`, [STARTER_PERSON])).rows[0];
      const w = s?.schedule?.windows?.[0];
      const starter = s ? { hours: w ? { start: w.start, end: w.end } : null, email: s.notify_channels.includes("email") } : null;
      const clothingPhotos = (await c.query("SELECT count(*)::int AS n FROM training_samples WHERE cap IS NOT NULL")).rows[0].n;
      const clothing = (await c.query(`SELECT m.item, m.passed, EXISTS (SELECT 1 FROM ai_rules r WHERE r.detection_type = 'ppe' AND r.is_enabled AND r.deleted_at IS NULL AND r.params->'ppeItems' ? m.item) AS used FROM clothing_models m`)).rows;
      return { plan, starter, clothingPhotos, clothing, aiAvailable: !!config.AI_SERVICE_TOKEN, emailDelivery: mailer.delivers, model, cameras };
    });
  });

  /** One live picture, what AI sees in it, and why this camera does or does not alert. Nothing is stored. */
  app.post("/cameras/:id/ai/check", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const s = await db.tx(dbContext(a), async (c) => {
      const cam = await camera(c, id);
      const status = (await c.query("SELECT status FROM cameras WHERE id = $1", [id])).rows[0].status as string;
      const plan = await tenantAiPlan(c);
      const rules = (await c.query(`
        SELECT r.id, r.name, r.detection_type, r.object_classes, r.confidence_threshold::float AS confidence_threshold, r.schedule, r.params, z.name AS zone_name, z.polygon AS zone_polygon
        FROM ai_rules r LEFT JOIN detection_zones z ON z.id = r.zone_id
        WHERE r.camera_id = $1 AND r.is_enabled AND r.deleted_at IS NULL ORDER BY r.created_at`, [id])).rows.filter((r) => plan.types.includes(r.detection_type) || r.detection_type === "ppe");
      const exclude = (await c.query("SELECT polygon FROM detection_zones WHERE camera_id = $1 AND kind = 'exclude'", [id])).rows.map((z) => z.polygon);
      if (plan.active) await audit(c, { ...meta(req, a), action: "camera.ai_checked", targetType: "camera", targetId: id });
      return { cam, status, plan, rules, exclude };
    });
    let photo: Buffer | null = null;
    if (s.plan.active && config.MEDIA_GATEWAY_ENABLED) {
      photo = await livePhoto(req, id, s.cam.has_sub);
    }
    const detections = photo && app.deps.detect && s.plan.types.length
      ? await app.deps.detect(photo).catch((e) => { req.log.warn({ camera: id, err: (e as Error).message }, "AI check: detector failed"); return null; }) : null;
    const now = new Date();
    return reply.header("cache-control", "no-store").send({
      checkedAt: now.toISOString(), photo: photo ? `data:image/jpeg;base64,${photo.toString("base64")}` : null,
      detections: detections ?? [], seen: detections ? seenText(detections) : null,
      zones: s.rules.filter((r) => r.zone_polygon).map((r) => ({ name: r.zone_name, polygon: r.zone_polygon })),
      result: verdict({ cameraStatus: s.status, aiEnabled: s.cam.ai_enabled, aiStatus: s.cam.ai_status, aiMessage: s.cam.ai_status_message,
        aiLastSeen: s.cam.ai_last_seen_at, planActive: s.plan.active, planTypes: s.plan.types, rules: s.rules, exclude: s.exclude, detections, hasPhoto: !!photo, now }),
    });
  });

  /** One press: AI on and starter rules for every camera. Rules people made themselves are never changed. */
  app.post("/ai/start-all", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour)");
    const b = z.object({ hours: z.object({ start: hhmm, end: hhmm }).refine((h) => h.start !== h.end, "The two times must be different").nullable(), email: z.boolean().default(false) }).parse(req.body);
    if (!config.AI_SERVICE_TOKEN) throw new HttpError(503, "ai_unavailable", "AI analysis is not set up on this Lensmon AI installation yet.");
    return db.tx(dbContext(a), async (c) => {
      const plan = await tenantAiPlan(c);
      if (!plan.active) throw forbidden(`Your subscription is ${plan.status ?? "missing"}. Renew it to use AI analysis.`, "subscription_inactive");
      if (!plan.types.length) throw forbidden("Your plan does not include AI analysis. Upgrade your plan to turn it on.", "plan_no_ai");
      if (b.email && !plan.email) throw forbidden("Email alerts are not included in your plan.", "email_not_in_plan");
      // Two presses at once must not create the starter rules twice.
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('ai-start-all:' || $1, 0))", [a.tenantId]);
      const cams = (await c.query("SELECT id, ai_enabled FROM cameras WHERE deleted_at IS NULL ORDER BY created_at")).rows;
      if (!cams.length) throw badRequest("Add a camera first.", "no_cameras");
      const existing = (await c.query("SELECT id, camera_id, name, detection_type, is_enabled FROM ai_rules WHERE deleted_at IS NULL")).rows;
      const channels = b.email ? ["in_app", "email"] : ["in_app"];
      const starters: RuleInput[] = [];
      if (plan.types.includes("person")) starters.push(ruleSchema.parse({ ...RULE_DEFAULTS.person, name: STARTER_PERSON, detectionType: "person", cooldownSec: 600, priority: b.hours ? "high" : "medium", notifyChannels: channels,
        schedule: b.hours ? { tz: "Asia/Kolkata", windows: [{ days: [1, 2, 3, 4, 5, 6, 7], ...b.hours }] } : null }));
      if (plan.types.includes("tamper")) starters.push(ruleSchema.parse({ ...RULE_DEFAULTS.tamper, name: STARTER_TAMPER, detectionType: "tamper", notifyChannels: channels }));
      let added = 0, updated = 0, kept = 0;
      for (const cam of cams) {
        const mine = existing.filter((r) => r.camera_id === cam.id);
        let count = mine.length;
        for (const s of starters) {
          const starter = mine.find((r) => r.name === s.name && r.detection_type === s.detectionType);
          if (starter) {
            await c.query("UPDATE ai_rules SET schedule = $2, priority = $3, notify_channels = $4, is_enabled = true WHERE id = $1",
              [starter.id, s.schedule ? JSON.stringify(s.schedule) : null, s.priority, s.notifyChannels]);
            updated++;
          } else if (mine.some((r) => r.detection_type === s.detectionType && r.is_enabled) || count >= 20) kept++;
          else {
            await c.query(
              `INSERT INTO ai_rules (tenant_id, camera_id, name, detection_type, zone_id, object_classes, confidence_threshold, schedule,
                                     min_duration_sec, cooldown_sec, priority, notify_channels, params, is_enabled)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`, [a.tenantId, cam.id, ...ruleValues(s)]);
            added++; count++;
          }
        }
      }
      const turnedOn = (await c.query(`UPDATE cameras SET ai_enabled = true, ai_status = 'pending', ai_status_message = NULL, ai_fps = NULL
        WHERE deleted_at IS NULL AND NOT ai_enabled`)).rowCount ?? 0;
      await audit(c, { ...meta(req, a), action: "ai.started_all", targetType: "tenant", targetId: a.tenantId!, metadata: { cameras: cams.length, turnedOn, added, updated, kept, hours: b.hours, email: b.email } });
      return { cameras: cams.length, turnedOn, rulesAdded: added, rulesUpdated: updated, rulesKept: kept };
    });
  });

  app.get("/cameras/:id/ai", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const cam = await camera(c, id);
      const plan = await tenantAiPlan(c);
      const modules = await moduleStatuses(c);
      const taught = [...(await passedClothing(c))];
      const zones = (await c.query(`SELECT z.id, z.name, z.kind, z.polygon, z.created_at, ref.taken_at AS reference_at
        FROM detection_zones z LEFT JOIN zone_references ref ON ref.zone_id = z.id WHERE z.camera_id = $1 ORDER BY z.created_at`, [id])).rows;
      const rules = (await c.query(`SELECT ${RULE_COLS} FROM ai_rules r WHERE r.camera_id = $1 AND r.deleted_at IS NULL ORDER BY r.created_at`, [id])).rows;
      return {
        camera: cam, plan, zones, rules, taught, aiAvailable: !!config.AI_SERVICE_TOKEN, emailDelivery: mailer.delivers,
        ruleTypes: RULE_TYPES.map((t) => {
          const own = t === "ppe" && taught.length > 0 && plan.types.includes("person");
          const released = own || !isModuleType(t) || modules[t].status === "released";
          return { type: t, label: TYPE_LABEL[t], module: isModuleType(t), released, allowed: own || (released && plan.types.includes(t)), defaults: RULE_DEFAULTS[t] };
        }),
      };
    });
  });

  app.put("/cameras/:id/ai", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await camera(c, id);
      if (enabled) {
        if (!config.AI_SERVICE_TOKEN) throw new HttpError(503, "ai_unavailable", "AI analysis is not set up on this Lensmon AI installation yet.");
        const plan = await tenantAiPlan(c);
        if (!plan.active) throw forbidden(`Your subscription is ${plan.status ?? "missing"}. Renew it to use AI analysis.`, "subscription_inactive");
        if (!plan.types.length) throw forbidden("Your plan does not include AI analysis. Upgrade your plan to turn it on.", "plan_no_ai");
      }
      const cam = (await c.query(
        `UPDATE cameras SET ai_enabled = $2, ai_status = CASE WHEN $2 THEN 'pending' ELSE 'disabled' END, ai_status_message = NULL, ai_fps = NULL
         WHERE id = $1 RETURNING id, ai_enabled, ai_status`, [id, enabled])).rows[0];
      await audit(c, { ...meta(req, a), action: enabled ? "camera.ai_enabled" : "camera.ai_disabled", targetType: "camera", targetId: id });
      return { camera: cam };
    });
  });

  /** Closer AI for an important camera: finds smaller and farther people, and uses about four times the computer power. */
  app.put("/cameras/:id/ai/quality", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const { quality } = z.object({ quality: z.enum(["standard", "high"]) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const cam = await camera(c, id);
      if (quality === "high" && cam.ai_quality !== "high") {
        if (!(await tenantAiPlan(c)).types.length) throw forbidden("Your plan does not include AI analysis.", "plan_no_ai");
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended('ai-high', 0))");
        // The limit is the server's, shared by all companies; only the number is read.
        const used = (await db.tx(SYSTEM_CONTEXT, (s) => s.query("SELECT count(*)::int AS n FROM cameras WHERE ai_quality = 'high' AND deleted_at IS NULL"))).rows[0].n as number;
        if (used >= config.AI_HIGH_MAX) throw conflict(`This server can run closer AI on ${config.AI_HIGH_MAX} ${config.AI_HIGH_MAX === 1 ? "camera" : "cameras"} at a time. Set another camera back to standard first.`, "high_limit");
      }
      await c.query("UPDATE cameras SET ai_quality = $2 WHERE id = $1", [id, quality]);
      await audit(c, { ...meta(req, a), action: "camera.ai_quality_changed", targetType: "camera", targetId: id, metadata: { quality } });
      return { quality };
    });
  });

  /** How right each rule is, from your marks. */
  app.get("/ai/accuracy", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    return db.tx(dbContext(a), async (c) => {
      const rules = await ruleAccuracy(c);
      const t = rules.reduce((s, r) => ({ alerts: s.alerts + r.alerts, real: s.real + r.real, wrong: s.wrong + r.wrong }), { alerts: 0, real: 0, wrong: 0 });
      return { rules, minMarks: MIN_MARKS, total: { ...t, unmarked: t.alerts - t.real - t.wrong, rightPct: t.real + t.wrong >= MIN_MARKS ? Math.round((100 * t.real) / (t.real + t.wrong)) : null } };
    });
  });

  /** Applies the suggestion shown. Worked out again here, so a stale page cannot set something else. */
  app.post("/rules/:id/suggestion", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const b = z.object({ field: z.enum(["confidenceThreshold", "minDurationSec", "minChangedPct"]), to: z.number() }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const s = (await ruleAccuracy(c, id))[0]?.suggestion;
      if (!s || s.field !== b.field || s.to !== b.to) throw conflict("This suggestion is out of date. Reload the page.", "suggestion_changed");
      await c.query(s.field === "confidenceThreshold" ? "UPDATE ai_rules SET confidence_threshold = $2 WHERE id = $1" : s.field === "minDurationSec" ? "UPDATE ai_rules SET min_duration_sec = $2 WHERE id = $1"
        : "UPDATE ai_rules SET params = jsonb_set(params, '{minChangedPct}', to_jsonb($2::int)) WHERE id = $1", [id, s.to]);
      await audit(c, { ...meta(req, a), action: "ai_rule.suggestion_applied", targetType: "ai_rule", targetId: id, metadata: { field: s.field, from: s.from, to: s.to } });
      return { ok: true };
    });
  });

  /** Each step from camera to phone, with its real state now. */
  app.get("/ai/flow", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    return db.tx(dbContext(a), async (c) => {
      const plan = await tenantAiPlan(c);
      const f = (await c.query(`SELECT
        (SELECT count(*)::int FROM cameras WHERE deleted_at IS NULL) AS cameras,
        (SELECT count(*)::int FROM cameras WHERE deleted_at IS NULL AND status = 'online') AS cameras_online,
        (SELECT count(*)::int FROM edge_devices WHERE status NOT IN ('revoked', 'pending')) AS devices,
        (SELECT count(*)::int FROM edge_devices WHERE status NOT IN ('revoked', 'pending') AND last_seen_at > now() - interval '3 minutes') AS devices_online,
        (SELECT count(*)::int FROM cameras WHERE deleted_at IS NULL AND ai_enabled) AS ai_on,
        (SELECT count(*)::int FROM cameras WHERE deleted_at IS NULL AND ai_enabled AND ai_status = 'active' AND ai_last_seen_at > now() - interval '5 minutes') AS ai_working,
        (SELECT count(*)::int FROM ai_rules r JOIN cameras cam ON cam.id = r.camera_id AND cam.deleted_at IS NULL WHERE r.is_enabled AND r.deleted_at IS NULL) AS rules,
        (SELECT count(*)::int FROM alerts WHERE first_seen_at > now() - interval '24 hours') AS alerts_24h,
        (SELECT count(*)::int FROM push_subscriptions) AS phones,
        (SELECT count(*)::int FROM push_subscriptions WHERE user_id = $1) AS my_phones`, [a.userId])).rows[0];
      return { ...f, planActive: plan.active && plan.types.length > 0, aiAvailable: !!config.AI_SERVICE_TOKEN, checkedAt: new Date().toISOString() };
    });
  });

  // ------------------------------------------------------------------ zones
  app.post("/cameras/:id/zones", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const b = zoneSchema.parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await camera(c, id);
      const n = (await c.query("SELECT count(*)::int AS n FROM detection_zones WHERE camera_id = $1", [id])).rows[0].n;
      if (n >= 20) throw conflict("A camera can have at most 20 zones");
      const zone = (await c.query(
        `INSERT INTO detection_zones (tenant_id, camera_id, name, kind, polygon) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, kind, polygon, created_at`, [a.tenantId, id, b.name, b.kind, JSON.stringify(b.polygon)])).rows[0];
      await audit(c, { ...meta(req, a), action: "zone.created", targetType: "camera", targetId: id, metadata: { zoneId: zone.id, name: b.name, kind: b.kind } });
      return { zone };
    });
  });

  app.patch("/zones/:id", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const b = parsePatch(zoneSchema, req.body);
    return db.tx(dbContext(a), async (c) => {
      const cur = (await c.query("SELECT * FROM detection_zones WHERE id = $1", [id])).rows[0];
      if (!cur) throw notFound("Zone not found");
      if (b.kind === "exclude" && cur.kind !== "exclude") {
        const used = (await c.query("SELECT 1 FROM ai_rules WHERE zone_id = $1 AND deleted_at IS NULL", [id])).rowCount;
        if (used) throw conflict("This zone is used by a rule, so it cannot become an ignore zone");
      }
      const zone = (await c.query(
        `UPDATE detection_zones SET name = coalesce($2, name), kind = coalesce($3, kind), polygon = coalesce($4, polygon), updated_at = now()
         WHERE id = $1 RETURNING id, name, kind, polygon, created_at`,
        [id, b.name ?? null, b.kind ?? null, b.polygon ? JSON.stringify(b.polygon) : null])).rows[0];
      await audit(c, { ...meta(req, a), action: "zone.updated", targetType: "camera", targetId: cur.camera_id, metadata: { zoneId: id } });
      return { zone };
    });
  });

  app.delete("/zones/:id", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const cur = (await c.query("SELECT camera_id, name FROM detection_zones WHERE id = $1", [id])).rows[0];
      if (!cur) throw notFound("Zone not found");
      const used = (await c.query("SELECT name FROM ai_rules WHERE zone_id = $1 AND deleted_at IS NULL", [id])).rows;
      if (used.length) throw conflict(`This zone is used by ${used.map((r) => `"${r.name}"`).join(", ")}. Change or delete those rules first.`, "zone_in_use");
      // Deleted rules may still reference it; detach them so history is kept.
      await c.query("UPDATE ai_rules SET zone_id = NULL WHERE zone_id = $1", [id]);
      await c.query("DELETE FROM detection_zones WHERE id = $1", [id]);
      await audit(c, { ...meta(req, a), action: "zone.deleted", targetType: "camera", targetId: cur.camera_id, metadata: { zoneId: id, name: cur.name } });
      return { ok: true };
    });
  });

  // ------------------------------------------------------------------ add-on modules and site survey
  // The modules are not built yet (docs/05-ppe-and-hygiene-plan.md). These routes report their status
  // and help prepare a site: which camera looks at what, and whether its video is good enough.
  app.get("/ai/modules", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    return db.tx(dbContext(a), async (c) => {
      const plan = await tenantAiPlan(c);
      const modules = await moduleStatuses(c);
      const cams = (await c.query(`
        SELECT cam.id, cam.name, b.name AS branch_name, cam.status, cam.resolution, cam.fps::float AS fps, cam.video_codec,
               s.width AS sub_width, s.height AS sub_height, s.fps::float AS sub_fps, s.codec AS sub_codec,
               p.role, p.notes, p.updated_at AS placement_updated_at
        FROM cameras cam JOIN branches b ON b.id = cam.branch_id
        LEFT JOIN camera_streams s ON s.camera_id = cam.id AND s.kind = 'sub'
        LEFT JOIN camera_placements p ON p.camera_id = cam.id
        WHERE cam.deleted_at IS NULL ORDER BY b.name, cam.name`)).rows;
      return {
        modules: MODULE_TYPES.map((m) => ({ ...modules[m], inPlan: plan.types.includes(m) })),
        roles: PLACEMENT_ROLES,
        cameras: cams.map((x) => {
          const main = parseResolution(x.resolution);
          const sub = x.sub_width && x.sub_height;
          const facts = {
            status: x.status, usesSubStream: !!sub, role: x.role ?? null,
            width: sub ? x.sub_width : main?.width ?? null, height: sub ? x.sub_height : main?.height ?? null,
            fps: (sub ? x.sub_fps : x.fps) ?? null, codec: (sub ? x.sub_codec : x.video_codec) ?? null,
          };
          return {
            id: x.id, name: x.name, branchName: x.branch_name, status: x.status, role: x.role ?? null, notes: x.notes ?? null,
            video: { width: facts.width, height: facts.height, fps: facts.fps, codec: facts.codec, usesSubStream: facts.usesSubStream },
            suitability: MODULE_TYPES.map((m) => suitability(m, facts)),
          };
        }),
      };
    });
  });

  app.put("/cameras/:id/placement", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const b = z.object({ role: z.enum(PLACEMENT_ROLES), notes: z.string().trim().max(500).nullable().default(null) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await camera(c, id);
      const placement = (await c.query(
        `INSERT INTO camera_placements (tenant_id, camera_id, role, notes, updated_by) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, camera_id) DO UPDATE SET role = EXCLUDED.role, notes = EXCLUDED.notes, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING camera_id, role, notes, updated_at`, [a.tenantId, id, b.role, b.notes || null, a.userId])).rows[0];
      await audit(c, { ...meta(req, a), action: "camera.placement_set", targetType: "camera", targetId: id, metadata: { role: b.role } });
      return { placement };
    });
  });

  app.delete("/cameras/:id/placement", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      await camera(c, id);
      await c.query("DELETE FROM camera_placements WHERE camera_id = $1", [id]);
      await audit(c, { ...meta(req, a), action: "camera.placement_cleared", targetType: "camera", targetId: id });
      return { ok: true };
    });
  });

  // ------------------------------------------------------------------ rules
  async function checkRule(c: pg.PoolClient, cameraId: string, r: RuleInput) {
    const plan = await tenantAiPlan(c);
    // A clothing check this company taught and tested itself comes with person detection.
    const own = plan.types.includes("person") && ownClothingRule(r.detectionType, r.params, await passedClothing(c));
    if (!own && isModuleType(r.detectionType) && (await moduleStatuses(c))[r.detectionType].status !== "released") {
      throw conflict(`${TYPE_LABEL[r.detectionType]} is not available yet. It is switched on only after its model passes evaluation.`, "module_not_released");
    }
    if (!own && !plan.types.includes(r.detectionType)) {
      throw forbidden(`${TYPE_LABEL[r.detectionType]} is not included in your plan.`, "rule_type_not_in_plan");
    }
    if (r.zoneId) {
      const z = (await c.query("SELECT kind FROM detection_zones WHERE id = $1 AND camera_id = $2", [r.zoneId, cameraId])).rows[0];
      if (!z) throw badRequest("Choose a zone drawn on this camera", "bad_zone");
      if (z.kind !== "include") throw badRequest("Ignore zones cannot be used as a rule's area", "bad_zone");
    }
    if (r.params.entryZoneId) {
      const z = (await c.query("SELECT kind FROM detection_zones WHERE id = $1 AND camera_id = $2", [r.params.entryZoneId, cameraId])).rows[0];
      if (!z || z.kind !== "include") throw badRequest("Choose an entry zone drawn on this camera", "bad_zone");
    }
    if (r.notifyChannels.includes("email") && !plan.email) throw forbidden("Email alerts are not included in your plan.", "email_not_in_plan");
  }
  const ruleValues = (r: RuleInput) => [r.name, r.detectionType, r.zoneId, r.objectClasses, r.confidenceThreshold, r.schedule ? JSON.stringify(r.schedule) : null,
    r.minDurationSec, r.cooldownSec, r.priority, r.notifyChannels, JSON.stringify(r.params), r.isEnabled];

  app.post("/cameras/:id/rules", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const b = ruleSchema.parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await camera(c, id);
      const n = (await c.query("SELECT count(*)::int AS n FROM ai_rules WHERE camera_id = $1 AND deleted_at IS NULL", [id])).rows[0].n;
      if (n >= 20) throw conflict("A camera can have at most 20 rules");
      await checkRule(c, id, b);
      const rule = (await c.query(
        `INSERT INTO ai_rules (tenant_id, camera_id, name, detection_type, zone_id, object_classes, confidence_threshold, schedule,
                               min_duration_sec, cooldown_sec, priority, notify_channels, params, is_enabled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
        [a.tenantId, id, ...ruleValues(b)])).rows[0];
      await audit(c, { ...meta(req, a), action: "ai_rule.created", targetType: "camera", targetId: id, metadata: { ruleId: rule.id, type: b.detectionType, name: b.name } });
      return { rule: (await c.query(`SELECT ${RULE_COLS} FROM ai_rules r WHERE r.id = $1`, [rule.id])).rows[0] };
    });
  });

  app.patch("/rules/:id", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const cur = (await c.query(`SELECT ${RULE_COLS} FROM ai_rules r WHERE r.id = $1 AND r.deleted_at IS NULL`, [id])).rows[0];
      if (!cur) throw notFound("Rule not found");
      // Merge onto the current rule, then validate the whole thing (cross-field checks need it).
      const merged = ruleSchema.parse({
        name: cur.name, detectionType: cur.detection_type, zoneId: cur.zone_id, objectClasses: cur.object_classes,
        confidenceThreshold: cur.confidence_threshold, minDurationSec: cur.min_duration_sec, cooldownSec: cur.cooldown_sec,
        priority: cur.priority, notifyChannels: cur.notify_channels, schedule: cur.schedule, params: cur.params, isEnabled: cur.is_enabled,
        ...(req.body as object),
      });
      if (merged.isEnabled) await checkRule(c, cur.camera_id, merged);
      await c.query(
        `UPDATE ai_rules SET name = $2, detection_type = $3, zone_id = $4, object_classes = $5, confidence_threshold = $6, schedule = $7,
                min_duration_sec = $8, cooldown_sec = $9, priority = $10, notify_channels = $11, params = $12, is_enabled = $13
         WHERE id = $1`, [id, ...ruleValues(merged)]);
      await audit(c, { ...meta(req, a), action: "ai_rule.updated", targetType: "camera", targetId: cur.camera_id, metadata: { ruleId: id } });
      return { rule: (await c.query(`SELECT ${RULE_COLS} FROM ai_rules r WHERE r.id = $1`, [id])).rows[0] };
    });
  });

  app.delete("/rules/:id", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const r = (await c.query("UPDATE ai_rules SET deleted_at = now(), is_enabled = false WHERE id = $1 AND deleted_at IS NULL RETURNING camera_id, name", [id])).rows[0];
      if (!r) throw notFound("Rule not found");
      await audit(c, { ...meta(req, a), action: "ai_rule.deleted", targetType: "camera", targetId: r.camera_id, metadata: { ruleId: id, name: r.name } });
      return { ok: true };
    });
  });

  // ------------------------------------------------------------------ alerts centre
  const alertList = z.object({
    status: z.enum(["active", "new", "acknowledged", "under_review", "resolved", "dismissed", "all"]).default("active"),
    search: z.string().trim().max(100).optional(),
    assigned: z.union([z.enum(["me", "none"]), uuid]).optional(),
    priority: z.enum(["critical", "high", "medium", "low"]).optional(),
    type: z.enum(RULE_TYPES).optional(),
    cameraId: uuid.optional(),
    branchId: uuid.optional(),
    verification: z.enum(["unverified", "confirmed", "false_positive"]).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    before: z.string().datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  });

  /** Filters shared by the list and its export. Every value is a parameter. */
  const alertWhere = (a: Auth, q: z.infer<typeof alertList>) => {
    const where: string[] = [];
    const args: unknown[] = [];
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replaceAll("?", `$${args.length}`)); };
    if (q.status === "active") where.push(`al.status IN ('open','notified','acknowledged','under_review')`);
    else if (q.status === "new") where.push("al.status IN ('open','notified')");
    else if (q.status !== "all") add("al.status = ?", q.status);
    if (q.priority) add("al.priority = ?", q.priority);
    if (q.type) add("al.detection_type = ?", q.type);
    if (q.cameraId) add("al.camera_id = ?", q.cameraId);
    if (q.branchId) add("al.branch_id = ?", q.branchId);
    if (q.verification) add("al.verification = ?", q.verification);
    if (q.from) add("al.last_seen_at >= ?", q.from);
    if (q.to) add("al.first_seen_at <= ?", q.to);
    if (q.before) add("al.first_seen_at < ?", q.before);
    if (q.assigned === "none") where.push("al.assigned_to IS NULL");
    else if (q.assigned) add("al.assigned_to = ?", q.assigned === "me" ? a.userId : q.assigned);
    for (const word of (q.search ?? "").split(/\s+/).filter(Boolean).slice(0, 6)) {
      const text = word.replace(/[%_\\]/g, "\\$&");
      const ref = /^(?:AL-)?([0-9a-f]{4,8})$/i.exec(word);
      if (ref) { args.push(`${ref[1]!.toLowerCase()}%`); }
      const byRef = ref ? ` OR al.id::text LIKE $${args.length}` : "";
      add(`(al.title ILIKE ? OR al.description ILIKE ? OR al.resolution_note ILIKE ? OR cam.name ILIKE ? OR b.name ILIKE ? OR ass.full_name ILIKE ?${byRef})`, `%${text}%`);
    }
    return { sql: `${where.length ? "AND " + where.join(" AND ") : ""} ${visible(a, "al.camera_id")}`, args };
  };
  const ALERT_FROM = `FROM alerts al JOIN cameras cam ON cam.id = al.camera_id LEFT JOIN branches b ON b.id = al.branch_id LEFT JOIN ai_rules r ON r.id = al.rule_id
        LEFT JOIN tenant_users ass ON ass.id = al.assigned_to`;

  app.get("/alerts/export.csv", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "alerts.view");
    if (!a.permissions.has("reports.view")) throw forbidden();
    const w = alertWhere(a, alertList.parse(req.query));
    const rows = await db.tx(dbContext(a), async (c) => {
      const rows = (await c.query(`
        SELECT al.id, al.first_seen_at, al.last_seen_at, al.title, al.description, al.priority, al.status, al.verification, cam.name AS camera, b.name AS branch,
               ass.full_name AS assigned, al.acknowledged_at, al.resolved_at, al.resolution_note, al.event_count, round(100 * al.max_confidence)::int AS confidence
        ${ALERT_FROM} WHERE true ${w.sql} ORDER BY al.first_seen_at DESC LIMIT 10000`, w.args)).rows;
      await audit(c, { ...meta(req, a), action: "alert.exported", targetType: "tenant", targetId: a.tenantId, metadata: { rows: rows.length } });
      return rows;
    });
    const csv = toCsv({ title: "Alerts", rows: rows.map((r) => ({ ...r, id: alertRef(r.id), status: r.status === "open" || r.status === "notified" ? "new" : r.status.replace("_", " "), verification: r.verification.replace("_", " ") })), columns: [
      { key: "id", label: "Alert" }, { key: "first_seen_at", label: "First seen (IST)", kind: "datetime" }, { key: "last_seen_at", label: "Last seen (IST)", kind: "datetime" },
      { key: "title", label: "What" }, { key: "description", label: "Reason" }, { key: "priority", label: "Priority" }, { key: "status", label: "Status" }, { key: "verification", label: "Review" },
      { key: "camera", label: "Camera" }, { key: "branch", label: "Location" }, { key: "assigned", label: "Assigned to" }, { key: "acknowledged_at", label: "Acknowledged (IST)", kind: "datetime" },
      { key: "resolved_at", label: "Closed (IST)", kind: "datetime" }, { key: "resolution_note", label: "Closing note" }, { key: "event_count", label: "Detections", kind: "int" }, { key: "confidence", label: "Top confidence %", kind: "int" }] });
    return reply.header("content-type", "text/csv; charset=utf-8").header("cache-control", "no-store").header("x-content-type-options", "nosniff")
      .header("content-disposition", `attachment; filename="lensmon-alerts-${new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)}.csv"`).send(csv);
  });

  app.get("/alerts", async (req) => {
    const a = requireTenantPermission(req, "alerts.view");
    const q = alertList.parse(req.query);
    const w = alertWhere(a, q);
    return db.tx(dbContext(a), async (c) => {
      const rows = (await c.query(`
        SELECT al.id, al.camera_id, cam.name AS camera_name, b.name AS branch_name, al.rule_id, r.name AS rule_name, al.detection_type,
               al.priority, al.status, al.verification, al.title, al.description, al.first_seen_at, al.last_seen_at, al.event_count,
               al.max_confidence::float AS max_confidence, al.snapshot_object_key, al.acknowledged_at, al.resolved_at, al.escalated_at,
               al.assigned_to, ass.full_name AS assigned_name
        ${ALERT_FROM} WHERE true ${w.sql}
        ORDER BY al.first_seen_at DESC, al.id DESC LIMIT ${q.limit + 1}`, w.args)).rows;
      const more = rows.length > q.limit;
      const alerts = rows.slice(0, q.limit).map(({ snapshot_object_key, ...r }) => ({ ...r, snapshot_url: snapUrl(snapshot_object_key) }));
      const counts = (await c.query(`
        SELECT count(*) FILTER (WHERE status IN ('open','notified'))::int AS needs_action,
               count(*) FILTER (WHERE status = 'acknowledged')::int AS acknowledged,
               count(*) FILTER (WHERE status = 'under_review')::int AS under_review,
               count(*) FILTER (WHERE assigned_to = $1 AND status NOT IN ('resolved','dismissed'))::int AS mine,
               count(*) FILTER (WHERE status IN ('open','notified','acknowledged','under_review') AND priority = 'critical')::int AS critical,
               count(*) FILTER (WHERE status IN ('open','notified','acknowledged','under_review') AND priority = 'high')::int AS high,
               count(*) FILTER (WHERE first_seen_at > date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')::int AS today,
               count(*) FILTER (WHERE verification = 'false_positive' AND first_seen_at > now() - interval '30 days')::int AS false_positive_30d,
               count(*) FILTER (WHERE verification <> 'unverified' AND first_seen_at > now() - interval '30 days')::int AS verified_30d
        FROM alerts al WHERE true ${visible(a, "al.camera_id")}`, [a.userId])).rows[0];
      return { alerts, counts, nextBefore: more ? alerts[alerts.length - 1]!.first_seen_at : null, canManage: a.permissions.has("alerts.manage") };
    });
  });

  app.get("/alerts/:id", async (req) => {
    const a = requireTenantPermission(req, "alerts.view");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const al = (await c.query(`
        SELECT al.*, al.max_confidence::float AS max_confidence, cam.name AS camera_name, b.name AS branch_name, r.name AS rule_name,
               r.zone_id, z.name AS zone_name, z.polygon AS zone_polygon, ua.full_name AS acknowledged_by_name, ur.full_name AS resolved_by_name, us.full_name AS assigned_name
        FROM alerts al JOIN cameras cam ON cam.id = al.camera_id LEFT JOIN branches b ON b.id = al.branch_id
        LEFT JOIN ai_rules r ON r.id = al.rule_id LEFT JOIN detection_zones z ON z.id = r.zone_id
        LEFT JOIN tenant_users ua ON ua.id = al.acknowledged_by LEFT JOIN tenant_users ur ON ur.id = al.resolved_by LEFT JOIN tenant_users us ON us.id = al.assigned_to
        WHERE al.id = $1 ${visible(a, "al.camera_id")}`, [id])).rows[0];
      if (!al) throw notFound("Alert not found");
      const events = (await c.query(`
        SELECT e.id, e.label, e.confidence::float AS confidence, e.bbox, e.frame_ts, e.message, e.object_count, e.inference_ms,
               e.snapshot_object_key, m.name AS model_name, m.version AS model_version, (mo.key IS NOT NULL) AS snapshot_available
        FROM ai_events e LEFT JOIN ai_models m ON m.id = e.model_id LEFT JOIN media_objects mo ON mo.key = e.snapshot_object_key
        WHERE e.alert_id = $1 ORDER BY e.frame_ts DESC LIMIT 100`, [id])).rows
        .map(({ snapshot_object_key, ...e }) => ({ ...e, snapshot_url: e.snapshot_available ? snapUrl(snapshot_object_key) : null }));
      const actions = (await c.query(`
        SELECT x.id, x.action, x.note, x.created_at, u.full_name AS actor_name FROM alert_actions x LEFT JOIN tenant_users u ON u.id = x.actor_user_id
        WHERE x.alert_id = $1 ORDER BY x.created_at`, [id])).rows;
      const clip = (await c.query(`SELECT ${CLIP_SQL} AS clip FROM alerts al ${CLIP_JOIN} WHERE al.id = $1`, [id])).rows[0]?.clip ?? null;
      const snapOk = al.snapshot_object_key ? !!(await c.query("SELECT 1 FROM media_objects WHERE key = $1", [al.snapshot_object_key])).rowCount : false;
      await c.query("UPDATE notifications SET status = 'read', read_at = now() WHERE alert_id = $1 AND user_id = $2 AND channel = 'in_app' AND read_at IS NULL", [id, a.userId]);
      const { snapshot_object_key, dedup_key: _d, ...rest } = al;
      return { alert: { ...rest, clip, snapshot_url: snapOk ? snapUrl(snapshot_object_key) : null, snapshot_expired: !!snapshot_object_key && !snapOk },
               events, actions, canManage: a.permissions.has("alerts.manage"),
               people: a.permissions.has("alerts.manage") ? (await assignablePeople(c, al.camera_id)).map((p) => ({ id: p.id, name: p.full_name })) : [] };
    });
  });

  const actionBody = z.object({
    action: z.enum(["acknowledge", "review", "assign", "resolve", "dismiss", "confirm", "false_positive", "comment", "reopen"]),
    note: z.string().trim().max(1000).optional(),
    /** For "assign": who handles it, or null for nobody. */
    assigneeId: uuid.nullable().optional(),
  });

  app.post("/alerts/:id/actions", async (req) => {
    const a = requireTenantPermission(req, "alerts.manage");
    const { id } = idParam.parse(req.params);
    const b = actionBody.parse(req.body);
    if (b.action === "assign" && b.assigneeId === undefined) throw badRequest("Choose a person");
    if (b.action === "comment" && !b.note) throw badRequest("Write a comment first");
    return db.tx(dbContext(a), async (c) => {
      const al = (await c.query(`SELECT al.id, al.status, al.camera_id, al.rule_id, al.title FROM alerts al WHERE al.id = $1 ${visible(a, "al.camera_id")} FOR UPDATE`, [id])).rows[0];
      if (!al) throw notFound("Alert not found");
      const active = ACTIVE.includes(al.status);
      let logged: string = b.action, note = b.note ?? null;
      switch (b.action) {
        case "acknowledge":
          if (!["open", "notified"].includes(al.status)) throw conflict("Only new alerts can be acknowledged");
          await c.query("UPDATE alerts SET status = 'acknowledged', acknowledged_by = $2, acknowledged_at = now() WHERE id = $1", [id, a.userId]);
          logged = "acknowledged"; break;
        case "review":
          if (!active || al.status === "under_review") throw conflict(active ? "This alert is already under review" : "This alert is already closed");
          await c.query("UPDATE alerts SET status = 'under_review', acknowledged_by = coalesce(acknowledged_by, $2), acknowledged_at = coalesce(acknowledged_at, now()) WHERE id = $1", [id, a.userId]);
          logged = "under_review"; break;
        case "assign": {
          if (!active) throw conflict("This alert is already closed");
          const r = await assignAlert(c, { tenantId: a.tenantId, alertId: id, cameraId: al.camera_id, title: al.title, assigneeId: b.assigneeId!, by: { id: a.userId, name: a.fullName },
            email: (await tenantAiPlan(c)).email, appOrigin: app.deps.config.APP_ORIGIN });
          if (!r) throw badRequest("This person cannot handle alerts from this camera", "not_assignable");
          logged = r.name ? "assigned" : "unassigned";
          note = [r.name ? `To ${r.name}` : null, b.note].filter(Boolean).join(". ") || null; break;
        }
        case "resolve":
        case "dismiss":
          if (!active) throw conflict("This alert is already closed");
          await c.query(`UPDATE alerts SET status = $3, resolved_by = $2, resolved_at = now(), resolution_note = $4 WHERE id = $1`,
            [id, a.userId, b.action === "resolve" ? "resolved" : "dismissed", b.note ?? null]);
          logged = b.action === "resolve" ? "resolved" : "dismissed"; break;
        case "confirm":
          await c.query("UPDATE alerts SET verification = 'confirmed' WHERE id = $1", [id]);
          logged = "confirmed"; break;
        case "false_positive":
          // A false alarm is also closed, so it stops asking for attention.
          await c.query(`UPDATE alerts SET verification = 'false_positive',
                           status = CASE WHEN status IN ('open','notified','acknowledged','under_review') THEN 'dismissed' ELSE status END,
                           resolved_by = CASE WHEN status IN ('open','notified','acknowledged','under_review') THEN $2 ELSE resolved_by END,
                           resolved_at = CASE WHEN status IN ('open','notified','acknowledged','under_review') THEN now() ELSE resolved_at END,
                           resolution_note = coalesce($3, resolution_note) WHERE id = $1`, [id, a.userId, b.note ?? null]);
          break;
        case "reopen":
          if (active) throw conflict("This alert is already open");
          // A reopened alert no longer absorbs new detections (they open a new alert instead).
          await c.query(`UPDATE alerts SET status = 'acknowledged', acknowledged_by = $2, acknowledged_at = now(), resolved_by = NULL,
                           resolved_at = NULL, dedup_key = camera_id::text || ':' || coalesce(rule_id::text, '-') || ':' || id::text WHERE id = $1`, [id, a.userId]);
          logged = "reopened"; break;
        case "comment":
          break;
      }
      await c.query("INSERT INTO alert_actions (tenant_id, alert_id, actor_user_id, action, note) VALUES ($1, $2, $3, $4, $5)",
        [a.tenantId, id, a.userId, logged, note]);
      await c.query("UPDATE notifications SET status = 'read', read_at = now() WHERE alert_id = $1 AND user_id = $2 AND channel = 'in_app' AND read_at IS NULL", [id, a.userId]);
      await audit(c, { ...meta(req, a), action: `alert.${logged}`, targetType: "alert", targetId: id });
      const updated = (await c.query("SELECT id, status, verification, acknowledged_at, resolved_at, resolution_note, assigned_to FROM alerts WHERE id = $1", [id])).rows[0];
      return { alert: updated };
    });
  });

  // ------------------------------------------------------------------ evidence snapshots
  app.get("/media/snapshots/:file", async (req, reply) => {
    const a = requireTenantPermission(req, "alerts.view");
    const { file } = z.object({ file: z.string().regex(/^[0-9a-f-]{36}\.jpg$/) }).parse(req.params);
    const obj = await db.tx(dbContext(a), async (c) => (await c.query(
      `SELECT data, content_type, storage, object_key FROM media_objects WHERE key = $1 AND kind <> 'training' AND expires_at > now() ${visible(a, "camera_id")}`,
      [`snapshots/${file}`])).rows[0]);
    if (!obj) throw notFound("Snapshot not found or deleted after the retention period");
    let body: Buffer | null = obj.data;
    if (obj.storage === "s3") {
      // Access was checked above (tenant RLS + camera visibility); only then is the object read.
      if (!app.deps.objects) throw new HttpError(503, "storage_unavailable", "Evidence storage is not configured on this server");
      body = await app.deps.objects.get(obj.object_key);
      if (!body) throw notFound("Snapshot not found or deleted after the retention period");
    }
    return reply.header("content-type", obj.content_type).header("cache-control", "private, max-age=3600")
      .header("x-content-type-options", "nosniff").header("content-disposition", "inline").send(body);
  });

  // ------------------------------------------------------------------ notifications (current user)
  app.get("/notifications", async (req) => {
    const a = requireAuth(req);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(req.query);
    return db.tx(dbContext(a), async (c) => {
      const notifications = (await c.query(`
        SELECT n.id, n.alert_id, n.task_id, n.template, n.subject, n.body, n.created_at, n.read_at, al.priority, al.status AS alert_status
        FROM notifications n LEFT JOIN alerts al ON al.id = n.alert_id
        WHERE n.user_id = $1 AND n.channel = 'in_app' ORDER BY n.created_at DESC LIMIT $2`, [a.userId, q.limit])).rows.map(({ task_id, ...n }) => ({ ...n, href: notificationHref({ ...n, task_id }) }));
      const unread = (await c.query("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND channel = 'in_app' AND read_at IS NULL", [a.userId])).rows[0].n;
      return { notifications, unread };
    });
  });

  app.post("/notifications/read", async (req) => {
    const a = requireAuth(req);
    const { ids } = z.object({ ids: z.array(uuid).max(100).optional() }).parse(req.body ?? {});
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(
        `UPDATE notifications SET status = 'read', read_at = now() WHERE user_id = $1 AND channel = 'in_app' AND read_at IS NULL
         ${ids ? "AND id = ANY($2)" : ""}`, ids ? [a.userId, ids] : [a.userId]);
      return { marked: r.rowCount };
    });
  });

  app.get("/notification-preferences", async (req) => {
    const a = requireAuth(req);
    return db.tx(dbContext(a), async (c) => {
      const u = (await c.query("SELECT alert_email_min_priority FROM tenant_users WHERE id = $1", [a.userId])).rows[0];
      const plan = await tenantAiPlan(c);
      return { alertEmailMinPriority: u?.alert_email_min_priority ?? "high", emailDelivery: mailer.delivers, emailInPlan: plan.email };
    });
  });

  app.put("/notification-preferences", async (req) => {
    const a = requireAuth(req);
    const b = z.object({ alertEmailMinPriority: z.enum(["critical", "high", "medium", "low", "none"]) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await c.query("UPDATE tenant_users SET alert_email_min_priority = $2 WHERE id = $1", [a.userId, b.alertEmailMinPriority]);
      await audit(c, { ...meta(req, a), action: "user.notification_preferences_updated", targetType: "user", targetId: a.userId, metadata: b });
      return { alertEmailMinPriority: b.alertEmailMinPriority };
    });
  });
}
