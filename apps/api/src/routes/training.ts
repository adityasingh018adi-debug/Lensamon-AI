/**
 * Training photos for the staff clothing module (/api/tenant/training). Client Admins only
 * (company.manage): turn collecting on or off, mark photos, delete them. Nothing here detects PPE.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { dbContext, requireTenantPermission, type Auth } from "../auth/context.js";
import { FIRST_MODEL, ITEMS, KEEP_DAYS, LABELS, MAX_SAMPLES, MAX_UNLABELLED } from "../hygiene/training.js";
import { CLOTHING, CLOTHING_NAME, markSql } from "../ai/clothing.js";
import { tenantAiPlan } from "../ai/plan.js";
import { readPhoto } from "../hygiene/service.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../lib/errors.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24 hours)");
const label = z.enum(LABELS);
/** Start of the name of rules this page makes, one per item and camera. */
const RULE = "Clothing check: ";

export async function trainingRoutes(app: FastifyInstance) {
  const { db, config } = app.deps;
  const meta = (req: FastifyRequest, a: Auth) => ({ tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null });

  app.get("/", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    return db.tx(dbContext(a), async (c) => {
      const s = (await c.query(`SELECT s.is_active, to_char(s.start_time, 'HH24:MI') AS start, to_char(s.end_time, 'HH24:MI') AS end, s.every_min, s.consent_at, u.full_name AS consent_by, s.test_requested_at, s.tested_at, s.test_error
        FROM training_settings s LEFT JOIN tenant_users u ON u.id = s.consent_by`)).rows[0] ?? null;
      const cameras = (await c.query(`SELECT cam.id, cam.name, b.name AS branch, cam.status, tc.camera_id IS NOT NULL AS chosen, tc.last_try_at, tc.last_result,
          (SELECT count(*)::int FROM training_samples p WHERE p.camera_id = cam.id) AS photos
        FROM cameras cam JOIN branches b ON b.id = cam.branch_id LEFT JOIN training_cameras tc ON tc.camera_id = cam.id
        WHERE cam.deleted_at IS NULL ORDER BY b.name, cam.name`)).rows;
      const n = (await c.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE labelled_at IS NULL)::int AS todo,
        ${ITEMS.flatMap((i) => LABELS.map((l) => `count(*) FILTER (WHERE ${i} = '${l}')::int AS ${i}_${l}`)).join(", ")} FROM training_samples`)).rows[0];
      const head = (await c.query(`SELECT ${["yes", "no"].map((v) => `count(*) FILTER (WHERE ${markSql("head")} = '${v}')::int AS ${v}`).join(", ")} FROM training_samples`)).rows[0];
      const models = (await c.query(`SELECT item, photos_with, photos_without, caught_pct::float AS caught_pct, false_alarm_pct::float AS false_alarm_pct, passed, trained_at FROM clothing_models`)).rows;
      const on = (await c.query("SELECT params->'ppeItems'->>0 AS item, camera_id FROM ai_rules WHERE name LIKE $1 AND detection_type = 'ppe' AND is_enabled AND deleted_at IS NULL", [`${RULE}%`])).rows;
      const checks = CLOTHING.map((i) => ({ item: i, name: CLOTHING_NAME[i], with: i === "head" ? head.yes : n[`${i}_yes`], without: i === "head" ? head.no : n[`${i}_no`],
        test: models.find((m) => m.item === i) ?? null, cameraIds: on.filter((r) => r.item === i).map((r) => r.camera_id) }));
      const items = Object.fromEntries(ITEMS.map((i) => [i, Object.fromEntries(LABELS.map((l) => [l, n[`${i}_${l}`]]))]));
      return { settings: s, cameras, total: n.total, todo: n.todo, items, checks, firstModel: FIRST_MODEL, maxPhotos: MAX_SAMPLES, maxTodo: MAX_UNLABELLED, keepDays: KEEP_DAYS,
        available: config.MEDIA_GATEWAY_ENABLED && !!app.deps.detect };
    });
  });

  app.put("/settings", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    const b = z.object({ isActive: z.boolean(), cameraIds: z.array(uuid).max(200).transform((x) => [...new Set(x)]), start: time, end: time,
      everyMin: z.union([z.literal(5), z.literal(10), z.literal(20), z.literal(30), z.literal(60)]), staffInformed: z.boolean().default(false) })
      .refine((x) => x.start < x.end, { message: "The end must be later than the start", path: ["end"] }).parse(req.body);
    if (b.isActive && !(config.MEDIA_GATEWAY_ENABLED && app.deps.detect)) throw new HttpError(503, "ai_unavailable", "Live video or the AI engine is not set up on this installation.");
    if (b.isActive && !b.staffInformed) throw badRequest("Confirm that your staff have been told first.", "consent_required");
    if (b.isActive && !b.cameraIds.length) throw badRequest("Choose at least one camera.", "no_cameras");
    return db.tx(dbContext(a), async (c) => {
      const found = (await c.query("SELECT id FROM cameras WHERE id = ANY($1) AND deleted_at IS NULL", [b.cameraIds])).rowCount;
      if (found !== b.cameraIds.length) throw notFound("Camera not found");
      if (b.isActive) {
        const sub = (await c.query("SELECT effective_status FROM current_subscriptions")).rows[0];
        if (!["active", "trialing", "past_due"].includes(sub?.effective_status)) throw new HttpError(403, "subscription_inactive", "Your subscription is not active.");
      }
      await c.query(`INSERT INTO training_settings (tenant_id, is_active, start_time, end_time, every_min, consent_by, consent_at)
        VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $2 THEN now() END)
        ON CONFLICT (tenant_id) DO UPDATE SET is_active = $2, start_time = $3, end_time = $4, every_min = $5, updated_at = now(),
          consent_by = CASE WHEN $2 THEN $6 ELSE training_settings.consent_by END, consent_at = CASE WHEN $2 THEN now() ELSE training_settings.consent_at END`,
      [a.tenantId, b.isActive, b.start, b.end, b.everyMin, b.isActive ? a.userId : null]);
      await c.query("DELETE FROM training_cameras WHERE NOT camera_id = ANY($1)", [b.cameraIds]);
      await c.query("INSERT INTO training_cameras (tenant_id, camera_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING", [a.tenantId, b.cameraIds]);
      await audit(c, { ...meta(req, a), action: b.isActive ? "training.started" : "training.stopped", targetType: "tenant", targetId: a.tenantId!,
        metadata: { cameras: b.cameraIds.length, start: b.start, end: b.end, everyMin: b.everyMin, staffInformed: b.staffInformed } });
      return { ok: true };
    });
  });

  app.get("/samples", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    return db.tx(dbContext(a), async (c) => ({ samples: (await c.query(`SELECT p.id, p.taken_at, cam.name AS camera FROM training_samples p JOIN cameras cam ON cam.id = p.camera_id
      WHERE p.labelled_at IS NULL ORDER BY p.taken_at, p.id LIMIT 30`)).rows }));
  });

  app.get("/samples/:id/image", async (req, reply) => {
    const a = requireTenantPermission(req, "company.manage");
    const { id } = idParam.parse(req.params);
    const jpeg = await db.tx(dbContext(a), async (c) => readPhoto(c, (await c.query("SELECT media_key FROM training_samples WHERE id = $1", [id])).rows[0]?.media_key ?? null, app.deps.objects));
    if (!jpeg) throw notFound("Photo not found or deleted");
    return reply.header("content-type", "image/jpeg").header("cache-control", "private, no-store").header("x-content-type-options", "nosniff").header("content-disposition", "inline").send(jpeg);
  });

  app.post("/samples/:id/label", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    const { id } = idParam.parse(req.params);
    const b = z.object({ cap: label, hairnet: label, mask: label, gloves: label, uniform: label, shoes: label })
      .refine((x) => !(x.cap === "yes" && x.hairnet === "yes"), "Choose cap or hairnet, not both").parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query("UPDATE training_samples SET hairnet = $2, mask = $3, gloves = $4, cap = $5, uniform = $6, shoes = $7, labelled_by = $8, labelled_at = now() WHERE id = $1",
        [id, b.hairnet, b.mask, b.gloves, b.cap, b.uniform, b.shoes, a.userId]);
      if (!r.rowCount) throw notFound("Photo not found or deleted");
      return { ok: true };
    });
  });

  /** A photo that is not a person, or that someone wants removed. Its marks go with it. */
  app.delete("/samples/:id", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query("DELETE FROM media_objects WHERE key = (SELECT media_key FROM training_samples WHERE id = $1)", [id]);
      if (!r.rowCount) throw notFound("Photo not found or deleted");
      await audit(c, { ...meta(req, a), action: "training.photo_deleted", targetType: "training_sample", targetId: id });
      return { ok: true };
    });
  });

  /** Learn from the marked photos and test the result. The worker does it within a few minutes. */
  app.post("/test", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    if (!app.deps.detect) throw new HttpError(503, "ai_unavailable", "The AI engine is not set up on this installation.");
    return db.tx(dbContext(a), async (c) => {
      const n = (await c.query(`SELECT ${CLOTHING.flatMap((i) => ["yes", "no"].map((v) => `count(*) FILTER (WHERE ${markSql(i)} = '${v}')::int AS ${i}_${v}`)).join(", ")} FROM training_samples`)).rows[0];
      if (!CLOTHING.some((i) => n[`${i}_yes`] >= FIRST_MODEL && n[`${i}_no`] >= FIRST_MODEL)) throw badRequest(`Mark at least ${FIRST_MODEL} photos with and ${FIRST_MODEL} without one item first.`, "too_few_photos");
      await c.query("UPDATE training_settings SET test_requested_at = coalesce(test_requested_at, now()), test_error = NULL");
      await audit(c, { ...meta(req, a), action: "training.test_requested", targetType: "tenant", targetId: a.tenantId! });
      return { ok: true };
    });
  });

  /** Turns one tested clothing check on for the chosen cameras, and off for all others. */
  app.put("/checks/:item", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    const { item } = z.object({ item: z.enum(CLOTHING) }).parse(req.params);
    const { cameraIds } = z.object({ cameraIds: z.array(uuid).max(200).transform((x) => [...new Set(x)]) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const name = `${RULE}${CLOTHING_NAME[item].toLowerCase()}`;
      if (cameraIds.length) {
        if (!(await tenantAiPlan(c)).types.includes("person")) throw forbidden("Your plan does not include person detection.", "rule_type_not_in_plan");
        if (!(await c.query("SELECT 1 FROM clothing_models WHERE item = $1 AND passed", [item])).rowCount) throw conflict("This check has not passed its test yet.", "test_not_passed");
        if ((await c.query("SELECT 1 FROM cameras WHERE id = ANY($1) AND deleted_at IS NULL", [cameraIds])).rowCount !== cameraIds.length) throw notFound("Camera not found");
      }
      await c.query("UPDATE ai_rules SET is_enabled = false WHERE name = $1 AND detection_type = 'ppe' AND is_enabled AND deleted_at IS NULL AND NOT camera_id = ANY($2)", [name, cameraIds]);
      await c.query("UPDATE ai_rules SET is_enabled = true WHERE name = $1 AND detection_type = 'ppe' AND NOT is_enabled AND deleted_at IS NULL AND camera_id = ANY($2)", [name, cameraIds]);
      await c.query(`INSERT INTO ai_rules (tenant_id, camera_id, name, detection_type, confidence_threshold, min_duration_sec, cooldown_sec, priority, notify_channels, params)
        SELECT $1, x, $2, 'ppe', 0.5, 2, 900, 'medium', '{in_app}', $4 FROM unnest($3::uuid[]) x
        WHERE NOT EXISTS (SELECT 1 FROM ai_rules r WHERE r.camera_id = x AND r.name = $2 AND r.detection_type = 'ppe' AND r.deleted_at IS NULL)`, [a.tenantId, name, cameraIds, JSON.stringify({ ppeItems: [item] })]);
      await c.query("UPDATE cameras SET ai_enabled = true, ai_status = 'pending', ai_status_message = NULL WHERE id = ANY($1) AND NOT ai_enabled", [cameraIds]);
      await audit(c, { ...meta(req, a), action: cameraIds.length ? "clothing_check.on" : "clothing_check.off", targetType: "tenant", targetId: a.tenantId!, metadata: { item, cameras: cameraIds.length } });
      return { ok: true };
    });
  });

  /** Stops collecting and deletes every training photo and mark, and what AI learned from them. */
  app.delete("/", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    return db.tx(dbContext(a), async (c) => {
      await c.query("UPDATE training_settings SET is_active = false, test_requested_at = NULL, tested_at = NULL, test_error = NULL, updated_at = now()");
      await c.query("DELETE FROM clothing_models");
      await c.query("UPDATE ai_rules SET is_enabled = false WHERE name LIKE $1 AND detection_type = 'ppe' AND is_enabled", [`${RULE}%`]);
      const deleted = (await c.query("DELETE FROM media_objects WHERE key IN (SELECT media_key FROM training_samples)")).rowCount ?? 0;
      await audit(c, { ...meta(req, a), action: "training.deleted_all", targetType: "tenant", targetId: a.tenantId!, metadata: { deleted } });
      return { deleted };
    });
  });
}
