/**
 * Training photos for the staff clothing module (/api/tenant/training). Client Admins only
 * (company.manage): turn collecting on or off, mark photos, delete them. Nothing here detects PPE.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { dbContext, requireTenantPermission, type Auth } from "../auth/context.js";
import { FIRST_MODEL, ITEMS, KEEP_DAYS, LABELS, MAX_SAMPLES, MAX_UNLABELLED } from "../hygiene/training.js";
import { readPhoto } from "../hygiene/service.js";
import { audit } from "../lib/audit.js";
import { badRequest, HttpError, notFound } from "../lib/errors.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24 hours)");
const label = z.enum(LABELS);

export async function trainingRoutes(app: FastifyInstance) {
  const { db, config } = app.deps;
  const meta = (req: FastifyRequest, a: Auth) => ({ tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null });

  app.get("/", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    return db.tx(dbContext(a), async (c) => {
      const s = (await c.query(`SELECT s.is_active, to_char(s.start_time, 'HH24:MI') AS start, to_char(s.end_time, 'HH24:MI') AS end, s.every_min, s.consent_at, u.full_name AS consent_by
        FROM training_settings s LEFT JOIN tenant_users u ON u.id = s.consent_by`)).rows[0] ?? null;
      const cameras = (await c.query(`SELECT cam.id, cam.name, b.name AS branch, cam.status, tc.camera_id IS NOT NULL AS chosen, tc.last_try_at, tc.last_result,
          (SELECT count(*)::int FROM training_samples p WHERE p.camera_id = cam.id) AS photos
        FROM cameras cam JOIN branches b ON b.id = cam.branch_id LEFT JOIN training_cameras tc ON tc.camera_id = cam.id
        WHERE cam.deleted_at IS NULL ORDER BY b.name, cam.name`)).rows;
      const n = (await c.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE labelled_at IS NULL)::int AS todo,
        ${ITEMS.flatMap((i) => LABELS.map((l) => `count(*) FILTER (WHERE ${i} = '${l}')::int AS ${i}_${l}`)).join(", ")} FROM training_samples`)).rows[0];
      const items = Object.fromEntries(ITEMS.map((i) => [i, Object.fromEntries(LABELS.map((l) => [l, n[`${i}_${l}`]]))]));
      return { settings: s, cameras, total: n.total, todo: n.todo, items, firstModel: FIRST_MODEL, maxPhotos: MAX_SAMPLES, maxTodo: MAX_UNLABELLED, keepDays: KEEP_DAYS,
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

  /** Stops collecting and deletes every training photo and mark. */
  app.delete("/", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    return db.tx(dbContext(a), async (c) => {
      await c.query("UPDATE training_settings SET is_active = false, updated_at = now()");
      const deleted = (await c.query("DELETE FROM media_objects WHERE key IN (SELECT media_key FROM training_samples)")).rowCount ?? 0;
      await audit(c, { ...meta(req, a), action: "training.deleted_all", targetType: "tenant", targetId: a.tenantId!, metadata: { deleted } });
      return { deleted };
    });
  });
}
