/**
 * Kitchen hygiene (/api/tenant/hygiene).
 *
 *  - reports.view     see the day and download the report (Viewers: only branches and cameras granted to them)
 *  - hygiene.record   take a photo, mark photos, fill in the checklist and temperatures (a Viewer may be granted this)
 *  - hygiene.manage   set up photo times, checklist items and temperature points (Client Admins; Location Managers for their locations)
 *  - company.manage   shifts and how long photos are kept, for the whole company
 *
 * People make every judgement; nothing here is presented as AI detection.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { dbContext, requireTenantPermission, type Auth } from "../auth/context.js";
import { emailAlertsAllowed } from "../ai/plan.js";
import { storeSnapshot } from "../alerts/service.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, HttpError, notFound } from "../lib/errors.js";
import { CONTENT_TYPES, render } from "../reports/export.js";
import { istDay } from "../workers/rollup.js";
import { CATEGORIES, complianceDoc, complianceOf, loadShifts, shiftHours, TEMPLATES, type Shift, hygieneDay, hygieneDoc, hygieneRecipients, limitText, notifyInApp, photoDays, POINT_KINDS, PROBLEMS, readPhoto, reportPhotos,
  PACKS, STARTER_ITEMS, STARTER_PHOTO_TIMES, STARTER_POINTS, type Scope } from "../hygiene/service.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const keys = <T extends object>(o: T) => Object.keys(o) as [string, ...string[]];
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24 hours)");
const times = (min: number) => z.array(time).min(min).max(12).transform((t) => [...new Set(t)].sort());
const days = z.array(z.number().int().min(1).max(7)).min(1).max(7).transform((d) => [...new Set(d)].sort());
const note = z.string().trim().max(500).nullish().transform((v) => v || null);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine((v) => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; }, "Not a real date");
const dayQuery = z.object({ day: day.optional(), branchId: uuid.optional().or(z.literal("")).transform((v) => v || null) });
const MAX_UPLOAD = 1_500_000;

const itemBody = z.object({ branchId: uuid, category: z.enum(keys(CATEGORIES)), title: z.string().trim().min(2).max(160), dueTime: time, days, photoRequired: z.boolean().default(false) });
const celsius = z.number().min(-80).max(400).multipleOf(0.1).nullable();
const pointBody = z.object({ branchId: uuid, name: z.string().trim().min(2).max(120), kind: z.enum(keys(POINT_KINDS)), minC: celsius, maxC: celsius, times: times(0) })
  .refine((b) => b.minC !== null || b.maxC !== null, { message: "Set a lowest or a highest temperature", path: ["maxC"] })
  .refine((b) => b.minC === null || b.maxC === null || b.minC < b.maxC, { message: "The lowest must be below the highest", path: ["minC"] });

export default async function hygieneRoutes(app: FastifyInstance) {
  const { db, config } = app.deps;
  const objects = () => app.deps.objects;
  const meta = (req: FastifyRequest, a: Auth) => ({ tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null });
  const viewer = (a: Auth) => (a.permissions.has("cameras.manage") ? null : a.userId); // same rule as the camera list

  /** 404 for a branch or camera outside the caller's scope. */
  async function branch(c: pg.PoolClient, a: Auth, id: string) {
    const b = (await c.query(`SELECT id, name FROM branches WHERE id = $1 AND ($2::uuid IS NULL OR id IN (SELECT branch_id FROM user_visible_branches WHERE user_id = $2))`, [id, viewer(a)])).rows[0];
    if (!b) throw notFound("Branch not found");
    return b as { id: string; name: string };
  }
  async function camera(c: pg.PoolClient, a: Auth, id: string) {
    const cam = (await c.query(`SELECT id, name FROM cameras WHERE id = $1 AND deleted_at IS NULL
      AND ($2::uuid IS NULL OR id IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = $2))`, [id, viewer(a)])).rows[0];
    if (!cam) throw notFound("Camera not found");
    return cam as { id: string; name: string };
  }
  async function scopeFor(c: pg.PoolClient, a: Auth, q: z.infer<typeof dayQuery>): Promise<Scope & { label: string }> {
    const today = istDay(new Date());
    const d = q.day ?? today;
    if (d > today) throw badRequest("The date cannot be in the future.");
    const b = q.branchId ? await branch(c, a, q.branchId) : null;
    return { day: d, branchId: b?.id ?? null, viewerUserId: viewer(a), label: b ? `Branch: ${b.name}` : viewer(a) ? "Branches shared with you" : "All branches" };
  }

  // ------------------------------------------------------------------ the day
  app.get("/day", async (req) => {
    const a = requireTenantPermission(req, "reports.view");
    const q = dayQuery.parse(req.query);
    return db.tx(dbContext(a), async (c) => {
      const s = await scopeFor(c, a, q);
      const data = await hygieneDay(c, s);
      const v = [viewer(a)];
      const cameras = (await c.query(`SELECT id, name, branch_id, status FROM cameras WHERE deleted_at IS NULL
        AND ($1::uuid IS NULL OR id IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = $1)) ORDER BY name`, v)).rows;
      const mine = new Set(viewer(a) ? (await c.query("SELECT branch_id FROM user_visible_branches WHERE user_id = $1", v)).rows.map((x) => x.branch_id) : []);
      const branches = (await c.query("SELECT id, name FROM branches ORDER BY name")).rows.filter((b) => !viewer(a) || mine.has(b.id));
      const points = (await c.query("SELECT id, name, kind, branch_id, min_c, max_c FROM hygiene_temperature_points WHERE deleted_at IS NULL ORDER BY name")).rows
        .filter((x) => (!viewer(a) || mine.has(x.branch_id)) && (!s.branchId || x.branch_id === s.branchId));
      const photoCameras = (await c.query(`SELECT count(*)::int AS n FROM hygiene_photo_schedules s JOIN cameras cam ON cam.id = s.camera_id AND cam.deleted_at IS NULL
        WHERE ($1::uuid IS NULL OR cam.branch_id = $1) AND ($2::uuid IS NULL OR cam.id IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = $2))`, [s.branchId, viewer(a)])).rows[0].n;
      const used = (await c.query(`SELECT EXISTS (SELECT 1 FROM hygiene_photo_schedules) OR EXISTS (SELECT 1 FROM hygiene_checklist_items WHERE deleted_at IS NULL)
        OR EXISTS (SELECT 1 FROM hygiene_temperature_points WHERE deleted_at IS NULL) AS yes`)).rows[0].yes;
      return { day: s.day, today: istDay(new Date()), ...data, cameras, branches, points, isSetUp: used, photoCameras, photoRetentionDays: await photoDays(c, a.tenantId), problems: PROBLEMS,
        photosAvailable: config.MEDIA_GATEWAY_ENABLED, canRecord: a.permissions.has("hygiene.record"), canManage: a.permissions.has("hygiene.manage"), canTeach: a.permissions.has("company.manage") };
    });
  });

  /** The last days (default), or one calendar month in India time. */
  const periodQuery = z.object({ days: z.coerce.number().int().refine((n) => [7, 14, 30].includes(n)).default(7), branchId: uuid.optional(),
    month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Use YYYY-MM").optional() });
  const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const label = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { ...o, timeZone: "UTC" });
  /** Score of the period, and of the period before it: the same number of days, or the whole month before. */
  async function compliance(c: pg.PoolClient, a: Auth & { tenantId: string }, q: z.infer<typeof periodQuery>) {
    const s = await scopeFor(c, a, { branchId: q.branchId ?? null }), shifts: Shift[] = await loadShifts(c, a.tenantId), today: string = s.day;
    let from = addDays(today, 1 - q.days), to = today, prevFrom = addDays(from, -q.days);
    let period = `${label(from, { day: "numeric", month: "short" })} to ${label(to, { day: "numeric", month: "short", year: "numeric" })}`, previous = `the ${q.days} days before`;
    if (q.month) {
      if (q.month > today.slice(0, 7)) throw badRequest("The month cannot be in the future.");
      from = `${q.month}-01`;
      const last = addDays(`${addDays(from, 31).slice(0, 7)}-01`, -1);
      to = last < today ? last : today;
      prevFrom = `${addDays(from, -1).slice(0, 7)}-01`;
      period = label(from, { month: "long", year: "numeric" }); previous = label(prevFrom, { month: "long", year: "numeric" });
    }
    const days: Parameters<typeof complianceOf>[0] = [];
    for (let day = prevFrom; day <= to; day = addDays(day, 1)) days.push({ day, data: await hygieneDay(c, { ...s, day }) });
    return { from, to, period, previous, shifts, label: s.label, result: complianceOf(days.filter((d) => d.day >= from), shifts), previousScore: complianceOf(days.filter((d) => d.day < from), shifts).score };
  }

  /** Compliance score for a period, by location, shift and type of check. */
  app.get("/compliance", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const a = requireTenantPermission(req, "reports.view");
    const q = periodQuery.parse(req.query);
    return db.tx(dbContext(a), async (c) => {
      const { result, ...r } = await compliance(c, a, q);
      return { days: q.days, ...result, period: r.period, previous: r.previous, previousScore: r.previousScore, hours: shiftHours(r.shifts) };
    });
  });

  app.get("/compliance/report", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "reports.view");
    const { format, ...q } = periodQuery.extend({ format: z.enum(["pdf", "xlsx"]).default("pdf") }).parse(req.query);
    const { doc, tenant, r } = await db.tx(dbContext(a), async (c) => {
      const r = await compliance(c, a, q);
      const tenant: string = (await c.query("SELECT name FROM tenants WHERE id = $1", [a.tenantId])).rows[0]?.name ?? "";
      await audit(c, { ...meta(req, a), action: "report.exported", targetType: "report", metadata: { dataset: "compliance", format, from: r.from, to: r.to, branchId: q.branchId ?? null } });
      return { doc: complianceDoc(tenant, r.result, { ...r, scope: r.label, now: new Date() }), tenant, r };
    });
    return reply.header("content-type", CONTENT_TYPES[format]).header("content-disposition", `attachment; filename="lensmon-compliance-${r.from}-to-${r.to}.${format}"`)
      .header("cache-control", "no-store").header("x-content-type-options", "nosniff")
      .send(await render(doc, format, 0, `${tenant} · ${r.label} · Generated by Lensmon AI. Confidential.`));
  });

  app.get("/report", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "reports.view");
    const q = dayQuery.extend({ format: z.enum(["pdf", "xlsx"]).default("pdf") }).parse(req.query);
    const now = new Date();
    const { doc, tenant, s } = await db.tx(dbContext(a), async (c) => {
      const s = await scopeFor(c, a, q);
      const d = await hygieneDay(c, s, now);
      const tenant: string = (await c.query("SELECT name FROM tenants WHERE id = $1", [a.tenantId])).rows[0]?.name ?? "";
      const label = new Date(`${s.day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
      const images = q.format === "pdf" ? await reportPhotos(c, d, objects()) : [];
      await audit(c, { ...meta(req, a), action: "report.exported", targetType: "report", metadata: { dataset: "hygiene", format: q.format, day: s.day, branchId: s.branchId } });
      return { doc: hygieneDoc(tenant, d, label, s.label, now, images), tenant, s };
    });
    return reply.header("content-type", CONTENT_TYPES[q.format]).header("content-disposition", `attachment; filename="lensmon-hygiene-${s.day}.${q.format}"`)
      .header("cache-control", "no-store").header("x-content-type-options", "nosniff")
      .send(await render(doc, q.format, 0, `${tenant} · ${s.label} · Generated by Lensmon AI. Confidential.`));
  });

  // ------------------------------------------------------------------ photos
  const sendPhoto = async (key: string | null, c: pg.PoolClient) => {
    const jpeg = await readPhoto(c, key, objects());
    if (!jpeg) throw notFound("Photo not found or deleted after the retention period");
    return jpeg;
  };
  const jpegReply = (reply: import("fastify").FastifyReply, body: Buffer) => reply.header("content-type", "image/jpeg").header("cache-control", "private, max-age=3600")
    .header("x-content-type-options", "nosniff").header("content-disposition", "inline").send(body);

  app.get("/photos/:id/image", async (req, reply) => {
    const a = requireTenantPermission(req, "reports.view");
    const { id } = idParam.parse(req.params);
    return jpegReply(reply, await db.tx(dbContext(a), async (c) => sendPhoto((await c.query(`SELECT media_key FROM hygiene_photos WHERE id = $1
      AND ($2::uuid IS NULL OR camera_id IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = $2))`, [id, viewer(a)])).rows[0]?.media_key ?? null, c)));
  });

  app.post("/photos", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "hygiene.record");
    const { cameraId } = z.object({ cameraId: uuid }).parse(req.body);
    if (!config.MEDIA_GATEWAY_ENABLED) throw new HttpError(503, "media_unavailable", "Live video is not enabled on this installation, so photos cannot be taken.");
    const photo = await db.tx(dbContext(a), async (c) => {
      await camera(c, a, cameraId);
      const sub = (await c.query("SELECT effective_status FROM current_subscriptions")).rows[0];
      if (!["active", "trialing", "past_due"].includes(sub?.effective_status)) throw new HttpError(403, "subscription_inactive", "Your subscription is not active.");
      if ((await c.query("SELECT 1 FROM hygiene_photos WHERE camera_id = $1 AND status = 'pending' AND source = 'manual'", [cameraId])).rowCount) {
        throw conflict("A photo from this camera is already being taken.", "photo_pending");
      }
      return (await c.query("INSERT INTO hygiene_photos (tenant_id, camera_id, source, due_at, requested_by) VALUES ($1, $2, 'manual', now(), $3) RETURNING id, status", [a.tenantId, cameraId, a.userId])).rows[0];
    });
    return reply.status(202).send({ photo });
  });

  /** One press: a photo from every camera chosen for photos in the set-up (within the caller's scope). */
  app.post("/photos/all", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "hygiene.record");
    const { branchId } = z.object({ branchId: uuid.nullish() }).parse(req.body);
    if (!config.MEDIA_GATEWAY_ENABLED) throw new HttpError(503, "media_unavailable", "Live video is not enabled on this installation, so photos cannot be taken.");
    const ids = await db.tx(dbContext(a), async (c) => {
      if (branchId) await branch(c, a, branchId);
      const sub = (await c.query("SELECT effective_status FROM current_subscriptions")).rows[0];
      if (!["active", "trialing", "past_due"].includes(sub?.effective_status)) throw new HttpError(403, "subscription_inactive", "Your subscription is not active.");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('hygiene-all:' || $1, 0))", [a.tenantId]);
      const cams = (await c.query(`SELECT cam.id, EXISTS (SELECT 1 FROM hygiene_photos p WHERE p.camera_id = cam.id AND p.status = 'pending' AND p.source = 'manual') AS busy
        FROM hygiene_photo_schedules s JOIN cameras cam ON cam.id = s.camera_id AND cam.deleted_at IS NULL
        WHERE ($1::uuid IS NULL OR cam.branch_id = $1) AND ($2::uuid IS NULL OR cam.id IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = $2))`, [branchId ?? null, viewer(a)])).rows;
      if (!cams.length) throw badRequest("No cameras are chosen for photos. Choose them in Set up.", "no_photo_cameras");
      const free = cams.filter((x) => !x.busy).map((x) => x.id);
      if (!free.length) throw conflict("Photos are already being taken.", "photo_pending");
      return (await c.query(`INSERT INTO hygiene_photos (tenant_id, camera_id, source, due_at, requested_by)
        SELECT $1, unnest($2::uuid[]), 'manual', now(), $3 RETURNING id`, [a.tenantId, free, a.userId])).rows.map((r) => r.id as string);
    });
    return reply.status(202).send({ ids });
  });

  app.post("/photos/:id/review", async (req) => {
    const a = requireTenantPermission(req, "hygiene.record");
    const { id } = idParam.parse(req.params);
    const b = z.object({ review: z.enum(["ok", "problem"]), problems: z.array(z.enum(keys(PROBLEMS))).max(6).default([]), note })
      .refine((x) => x.review === "ok" || x.problems.length > 0, { message: "Choose what is wrong", path: ["problems"] }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const p = (await c.query(`SELECT id, status, review FROM hygiene_photos WHERE id = $1
        AND ($2::uuid IS NULL OR camera_id IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = $2)) FOR UPDATE`, [id, viewer(a)])).rows[0];
      if (!p) throw notFound("Photo not found");
      if (p.status !== "captured") throw conflict("There is no photo to check yet.", "no_photo");
      const problems = b.review === "ok" ? [] : [...new Set(b.problems)];
      await c.query("UPDATE hygiene_photos SET review = $2, problems = $3, note = $4, reviewed_by = $5, reviewed_at = now() WHERE id = $1", [id, b.review, problems, b.note, a.userId]);
      await audit(c, { ...meta(req, a), action: "hygiene.photo_reviewed", targetType: "hygiene_photo", targetId: id, metadata: { review: b.review, problems, previous: p.review } });
      return { ok: true };
    });
  });

  // ------------------------------------------------------------------ filling in the checklist
  app.post("/checklist-items/:id/entry", { bodyLimit: 2_200_000 }, async (req) => {
    const a = requireTenantPermission(req, "hygiene.record");
    const { id } = idParam.parse(req.params);
    const b = z.object({ day: day.optional(), result: z.enum(["done", "problem"]), note, photoJpeg: z.string().max(2_100_000).regex(/^[A-Za-z0-9+/]+=*$/, "Not a photo").optional() })
      .refine((x) => x.result === "done" || x.note, { message: "Write what the problem is", path: ["note"] }).parse(req.body);
    const now = new Date(), today = istDay(now), d = b.day ?? today;
    // Yesterday is allowed so a closing task can be ticked just after midnight; the real time is always recorded.
    if (d !== today && d !== istDay(now, -1)) throw badRequest("Only today's or yesterday's checklist can be filled in.", "day_closed");
    const jpeg = b.photoJpeg ? Buffer.from(b.photoJpeg, "base64") : null;
    if (jpeg && (jpeg.length > MAX_UPLOAD || jpeg[0] !== 0xff || jpeg[1] !== 0xd8)) throw badRequest("The photo must be a JPEG under 1.5 MB.", "bad_photo");
    return db.tx(dbContext(a), async (c) => {
      const item = (await c.query("SELECT id, branch_id, photo_required, extract(isodow FROM $2::date) = ANY (days) AS planned FROM hygiene_checklist_items WHERE id = $1 AND deleted_at IS NULL", [id, d])).rows[0];
      if (!item) throw notFound("Checklist item not found");
      await branch(c, a, item.branch_id);
      if (!item.planned) throw badRequest("This task is not planned for that day.", "not_planned");
      const before = (await c.query("SELECT result, media_key FROM hygiene_checklist_entries WHERE item_id = $1 AND day = $2 FOR UPDATE", [id, d])).rows[0];
      if (item.photo_required && b.result === "done" && !jpeg && !before?.media_key) throw badRequest("This task needs a photo.", "photo_required");
      const key = jpeg ? await storeSnapshot(c, a.tenantId, null, jpeg, await photoDays(c, a.tenantId), objects(), "staff_photo") : null;
      const e = (await c.query(`
        INSERT INTO hygiene_checklist_entries (tenant_id, item_id, day, result, note, media_key, done_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (tenant_id, item_id, day) DO UPDATE SET result = EXCLUDED.result, note = EXCLUDED.note,
          media_key = coalesce(EXCLUDED.media_key, hygiene_checklist_entries.media_key), done_by = EXCLUDED.done_by, done_at = now()
        RETURNING id`, [a.tenantId, id, d, b.result, b.note, key, a.userId])).rows[0];
      await audit(c, { ...meta(req, a), action: before ? "hygiene.check_changed" : "hygiene.check_recorded", targetType: "hygiene_checklist_item", targetId: id,
        metadata: { day: d, result: b.result, previous: before?.result ?? null } });
      return { id: e.id };
    });
  });

  app.get("/checklist-entries/:id/image", async (req, reply) => {
    const a = requireTenantPermission(req, "reports.view");
    const { id } = idParam.parse(req.params);
    return jpegReply(reply, await db.tx(dbContext(a), async (c) => {
      const e = (await c.query("SELECT e.media_key, i.branch_id FROM hygiene_checklist_entries e JOIN hygiene_checklist_items i ON i.id = e.item_id WHERE e.id = $1", [id])).rows[0];
      if (!e) throw notFound("Photo not found");
      await branch(c, a, e.branch_id);
      return sendPhoto(e.media_key, c);
    }));
  });

  // ------------------------------------------------------------------ temperature readings
  app.post("/temperature-points/:id/readings", async (req, reply) => {
    const a = requireTenantPermission(req, "hygiene.record");
    const { id } = idParam.parse(req.params);
    const b = z.object({ valueC: z.number().min(-100).max(500), note }).parse(req.body);
    const value = Math.round(b.valueC * 10) / 10;
    const r = await db.tx(dbContext(a), async (c) => {
      const p = (await c.query("SELECT id, name, branch_id, min_c, max_c FROM hygiene_temperature_points WHERE id = $1 AND deleted_at IS NULL FOR UPDATE", [id])).rows[0];
      if (!p) throw notFound("Temperature point not found");
      const br = await branch(c, a, p.branch_id);
      const breach = (p.min_c !== null && value < p.min_c) || (p.max_c !== null && value > p.max_c);
      // Asking for the action also catches typing mistakes before they are stored for good.
      if (breach && !b.note) throw badRequest(`${value} °C is outside the limit (${limitText(p.min_c, p.max_c)}). Check the number, then write what you did about it.`, "action_required");
      // The reading answers the nearest open planned time: from 1 hour before to 2 hours after it.
      const slot = (await c.query(`
        SELECT sl.slot::text AS slot, dd.day::text AS day FROM hygiene_temperature_points t
        CROSS JOIN LATERAL unnest(ARRAY[$2::date, $2::date - 1, $2::date + 1]) AS dd(day) CROSS JOIN LATERAL unnest(t.times) AS sl(slot)
        CROSS JOIN LATERAL (SELECT (dd.day + sl.slot) AT TIME ZONE 'Asia/Kolkata' AS due_at) d
        WHERE t.id = $1 AND t.created_at <= d.due_at AND now() BETWEEN d.due_at - interval '1 hour' AND d.due_at + interval '2 hours'
          AND NOT EXISTS (SELECT 1 FROM hygiene_temperature_logs l WHERE l.point_id = t.id AND l.day = dd.day AND l.slot = sl.slot)
        ORDER BY abs(extract(epoch FROM now() - d.due_at)) LIMIT 1`, [id, istDay(new Date())])).rows[0];
      const log = (await c.query(`
        INSERT INTO hygiene_temperature_logs (tenant_id, point_id, day, slot, value_c, min_c, max_c, is_breach, note, recorded_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [a.tenantId, id, slot?.day ?? istDay(new Date()), slot?.slot ?? null, value, p.min_c, p.max_c, breach, b.note, a.userId])).rows[0];
      await audit(c, { ...meta(req, a), action: "hygiene.temperature_recorded", targetType: "hygiene_temperature_point", targetId: id, metadata: { value, breach } });
      if (breach) {
        const features = (await c.query("SELECT p.features FROM current_subscriptions s JOIN subscription_plans p ON p.id = s.plan_id")).rows[0]?.features;
        const subject = `Temperature outside limit: ${p.name} ${value} °C`;
        const text = `${p.name} (${br.name}) was ${value} °C. The limit is ${limitText(p.min_c, p.max_c)}. Recorded by ${a.fullName}. Action: ${b.note}`;
        for (const u of await hygieneRecipients(c, a.tenantId, p.branch_id)) {
          await notifyInApp(c, a.tenantId, u.id, "hygiene.temperature_breach", subject, text, `hyg:breach:${log.id}`);
          if (u.role === "client_admin" && u.alert_email_min_priority !== "none" && emailAlertsAllowed(features)) {
            await c.query(`INSERT INTO notifications (tenant_id, user_id, channel, template, recipient, subject, body, status, next_retry_at, dedup_key)
              VALUES ($1, $2, 'email', 'hygiene.temperature_breach', $3, $4, $5, 'pending', now(), $6) ON CONFLICT DO NOTHING`,
              [a.tenantId, u.id, u.email, `[Lensmon AI] ${subject}`, `${text}\n\nOpen the log: ${config.APP_ORIGIN}/app/hygiene`, `hyg:breach:${log.id}:email:${u.id}`]);
          }
        }
      }
      return { id: log.id, breach, slot: slot?.slot?.slice(0, 5) ?? null };
    });
    return reply.status(201).send(r);
  });

  // ------------------------------------------------------------------ set-up (Client Admins)
  app.get("/setup", async (req) => {
    const a = requireTenantPermission(req, "hygiene.manage");
    const v = [viewer(a)], mine = (col: string) => `AND ($1::uuid IS NULL OR ${col} IN (SELECT branch_id FROM user_visible_branches WHERE user_id = $1))`;
    return db.tx(dbContext(a), async (c) => ({
      branches: (await c.query(`SELECT id, name, industry FROM branches WHERE true ${mine("id")} ORDER BY name`, v)).rows,
      shifts: await loadShifts(c, a.tenantId), canManageCompany: a.permissions.has("company.manage"),
      templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, label: t.label, description: t.description, items: t.items.map((i) => i.title), points: t.points.map((i) => i.name), cameraChecks: t.cameraChecks })),
      cameras: (await c.query(`SELECT cam.id, cam.name, b.name AS branch, cam.status, s.days, s.is_active,
          (SELECT array_agg(to_char(x, 'HH24:MI') ORDER BY x) FROM unnest(s.times) x) AS times
        FROM cameras cam JOIN branches b ON b.id = cam.branch_id LEFT JOIN hygiene_photo_schedules s ON s.camera_id = cam.id
        WHERE cam.deleted_at IS NULL AND ($1::uuid IS NULL OR cam.id IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = $1)) ORDER BY b.name, cam.name`, v)).rows,
      items: (await c.query(`SELECT i.id, i.branch_id, b.name AS branch, i.category, i.title, to_char(i.due_time, 'HH24:MI') AS due_time, i.days, i.photo_required
        FROM hygiene_checklist_items i JOIN branches b ON b.id = i.branch_id WHERE i.deleted_at IS NULL ${mine("i.branch_id")} ORDER BY b.name, i.due_time, i.title`, v)).rows,
      points: (await c.query(`SELECT t.id, t.branch_id, b.name AS branch, t.name, t.kind, t.min_c, t.max_c,
          coalesce((SELECT array_agg(to_char(x, 'HH24:MI') ORDER BY x) FROM unnest(t.times) x), '{}') AS times
        FROM hygiene_temperature_points t JOIN branches b ON b.id = t.branch_id WHERE t.deleted_at IS NULL ${mine("t.branch_id")} ORDER BY b.name, t.name`, v)).rows,
      starter: { items: STARTER_ITEMS.length, points: STARTER_POINTS.length, photoTimes: STARTER_PHOTO_TIMES },
      packs: Object.entries(PACKS).map(([id, p]) => ({ id, label: p.label, description: p.description, items: p.items.map((i) => i.title), points: p.points.map((i) => i.name) })), categories: CATEGORIES, pointKinds: POINT_KINDS, photoRetentionDays: await photoDays(c, a.tenantId),
      photosAvailable: config.MEDIA_GATEWAY_ENABLED,
    }));
  });

  const scheduleBody = z.object({ times: times(1), days, isActive: z.boolean().default(true) });
  const setSchedule = async (c: pg.PoolClient, a: Auth, cameraId: string, b: z.infer<typeof scheduleBody>) => {
    await camera(c, a, cameraId);
    await c.query(`INSERT INTO hygiene_photo_schedules (tenant_id, camera_id, times, days, is_active, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (tenant_id, camera_id) DO UPDATE SET times = EXCLUDED.times, days = EXCLUDED.days, is_active = EXCLUDED.is_active, updated_by = EXCLUDED.updated_by, active_from = now()`,
      [a.tenantId, cameraId, b.times, b.days, b.isActive, a.userId]);
  };
  /** The same times for several cameras: all of them or none. */
  app.put("/schedules", async (req) => {
    const a = requireTenantPermission(req, "hygiene.manage");
    const { cameraIds, ...b } = scheduleBody.extend({ cameraIds: z.array(uuid).min(1).max(200) }).parse(req.body);
    const ids = [...new Set(cameraIds)];
    return db.tx(dbContext(a), async (c) => {
      for (const id of ids) await setSchedule(c, a, id, b);
      await audit(c, { ...meta(req, a), action: "hygiene.photo_schedule_set", targetType: "camera", metadata: { cameraIds: ids, ...b } });
      return { cameras: ids.length };
    });
  });
  app.put("/schedules/:id", async (req) => {
    const a = requireTenantPermission(req, "hygiene.manage");
    const { id } = idParam.parse(req.params);
    const b = scheduleBody.parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await setSchedule(c, a, id, b);
      await audit(c, { ...meta(req, a), action: "hygiene.photo_schedule_set", targetType: "camera", targetId: id, metadata: b });
      return { ok: true };
    });
  });
  app.delete("/schedules/:id", async (req) => {
    const a = requireTenantPermission(req, "hygiene.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      await camera(c, a, id);
      if (!(await c.query("DELETE FROM hygiene_photo_schedules WHERE camera_id = $1", [id])).rowCount) throw notFound("No photo times are set for this camera");
      await audit(c, { ...meta(req, a), action: "hygiene.photo_schedule_removed", targetType: "camera", targetId: id });
      return { ok: true };
    });
  });

  app.put("/settings", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    const b = z.object({ photoDays: z.number().int().min(1).max(90) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await c.query(`INSERT INTO hygiene_settings (tenant_id, photo_days, updated_by) VALUES ($1, $2, $3)
        ON CONFLICT (tenant_id) DO UPDATE SET photo_days = EXCLUDED.photo_days, updated_by = EXCLUDED.updated_by, updated_at = now()`, [a.tenantId, b.photoDays, a.userId]);
      // Also for photos already stored (AI alert snapshots are not touched).
      await c.query(`UPDATE media_objects m SET expires_at = m.created_at + make_interval(days => $1)
        WHERE m.expires_at > now() AND (EXISTS (SELECT 1 FROM hygiene_photos p WHERE p.media_key = m.key) OR EXISTS (SELECT 1 FROM hygiene_checklist_entries e WHERE e.media_key = m.key))`, [b.photoDays]);
      await audit(c, { ...meta(req, a), action: "hygiene.photo_retention_set", targetType: "tenant", targetId: a.tenantId, metadata: b });
      return { ok: true };
    });
  });

  /** Company-wide. Scores are worked out when they are shown, so this also regroups past days. */
  app.put("/shifts", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    const b = z.object({ shifts: z.array(z.object({ name: z.string().trim().min(1).max(30), start: time })).min(1).max(4) }).parse(req.body);
    const shifts = [...b.shifts].sort((x, y) => (x.start < y.start ? -1 : 1));
    if (new Set(shifts.map((s) => s.name.toLowerCase())).size < shifts.length) throw badRequest("Give each shift a different name.");
    if (new Set(shifts.map((s) => s.start)).size < shifts.length) throw badRequest("Two shifts cannot start at the same time.");
    return db.tx(dbContext(a), async (c) => {
      await c.query(`INSERT INTO hygiene_settings (tenant_id, shifts, updated_by) VALUES ($1, $2, $3)
        ON CONFLICT (tenant_id) DO UPDATE SET shifts = EXCLUDED.shifts, updated_by = EXCLUDED.updated_by, updated_at = now()`, [a.tenantId, JSON.stringify(shifts), a.userId]);
      await audit(c, { ...meta(req, a), action: "hygiene.shifts_set", targetType: "tenant", targetId: a.tenantId, metadata: { shifts } });
      return { shifts };
    });
  });

  const MAX_ROWS = 200;
  async function room(c: pg.PoolClient, table: "hygiene_checklist_items" | "hygiene_temperature_points", adding = 1) {
    const n = (await c.query(`SELECT count(*)::int AS n FROM ${table} WHERE deleted_at IS NULL`)).rows[0].n;
    if (n + adding > MAX_ROWS) throw badRequest(`At most ${MAX_ROWS} can be set up.`, "too_many");
  }
  const addItem = async (c: pg.PoolClient, a: Auth, b: z.infer<typeof itemBody>) => (await c.query(
    "INSERT INTO hygiene_checklist_items (tenant_id, branch_id, category, title, due_time, days, photo_required, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
    [a.tenantId, b.branchId, b.category, b.title, b.dueTime, b.days, b.photoRequired, a.userId])).rows[0].id as string;
  const addPoint = async (c: pg.PoolClient, a: Auth, b: z.infer<typeof pointBody>) => (await c.query(
    "INSERT INTO hygiene_temperature_points (tenant_id, branch_id, name, kind, min_c, max_c, times, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
    [a.tenantId, b.branchId, b.name, b.kind, b.minC, b.maxC, b.times, a.userId])).rows[0].id as string;

  // Editing retires the old row and adds a new one, so past reports keep showing what was expected then.
  for (const r of [
    { url: "/checklist-items", table: "hygiene_checklist_items", what: "checklist_item", body: itemBody, add: addItem },
    { url: "/temperature-points", table: "hygiene_temperature_points", what: "temperature_point", body: pointBody, add: addPoint },
  ] as const) {
    app.post(r.url, async (req, reply) => {
      const a = requireTenantPermission(req, "hygiene.manage");
      const b = r.body.parse(req.body);
      const id = await db.tx(dbContext(a), async (c) => {
        await branch(c, a, b.branchId);
        await room(c, r.table);
        const id = await r.add(c, a, b as never);
        await audit(c, { ...meta(req, a), action: `hygiene.${r.what}_added`, targetType: r.table, targetId: id, metadata: b });
        return id;
      });
      return reply.status(201).send({ id });
    });
    app.put(`${r.url}/:id`, async (req) => {
      const a = requireTenantPermission(req, "hygiene.manage");
      const { id } = idParam.parse(req.params);
      const b = r.body.parse(req.body);
      return db.tx(dbContext(a), async (c) => {
        if (!(await c.query(`UPDATE ${r.table} SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR branch_id IN (SELECT branch_id FROM user_visible_branches WHERE user_id = $2))`, [id, viewer(a)])).rowCount) throw notFound();
        await branch(c, a, b.branchId);
        const next = await r.add(c, a, b as never);
        await audit(c, { ...meta(req, a), action: `hygiene.${r.what}_changed`, targetType: r.table, targetId: next, metadata: { replaces: id, ...b } });
        return { id: next };
      });
    });
    app.delete(`${r.url}/:id`, async (req) => {
      const a = requireTenantPermission(req, "hygiene.manage");
      const { id } = idParam.parse(req.params);
      return db.tx(dbContext(a), async (c) => {
        if (!(await c.query(`UPDATE ${r.table} SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR branch_id IN (SELECT branch_id FROM user_visible_branches WHERE user_id = $2))`, [id, viewer(a)])).rowCount) throw notFound();
        await audit(c, { ...meta(req, a), action: `hygiene.${r.what}_removed`, targetType: r.table, targetId: id });
        return { ok: true };
      });
    });
  }

  app.post("/starter", async (req, reply) => {
    const a = requireTenantPermission(req, "hygiene.manage");
    const { branchId, replace, template } = z.object({ branchId: uuid, replace: z.boolean().default(false), template: z.enum(Object.keys(TEMPLATES) as [keyof typeof TEMPLATES]).default("restaurant") }).parse(req.body);
    const { items, points } = TEMPLATES[template];
    const all = [1, 2, 3, 4, 5, 6, 7];
    await db.tx(dbContext(a), async (c) => {
      await branch(c, a, branchId);
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('hygiene-starter:' || $1, 0))", [branchId]);
      // Replacing retires the current list; past records and reports stay.
      if (replace) for (const t of ["hygiene_checklist_items", "hygiene_temperature_points"]) {
        await c.query(`UPDATE ${t} SET deleted_at = now() WHERE branch_id = $1 AND deleted_at IS NULL`, [branchId]);
      }
      const has = (await c.query(`SELECT EXISTS (SELECT 1 FROM hygiene_checklist_items WHERE branch_id = $1 AND deleted_at IS NULL)
        OR EXISTS (SELECT 1 FROM hygiene_temperature_points WHERE branch_id = $1 AND deleted_at IS NULL) AS yes`, [branchId])).rows[0].yes;
      if (has) throw conflict("This branch already has a checklist or temperature points.", "already_set_up");
      await room(c, "hygiene_checklist_items", items.length);
      await room(c, "hygiene_temperature_points", points.length);
      for (const i of items) await addItem(c, a, { branchId, category: i.category, title: i.title, dueTime: i.due, days: i.days ?? all, photoRequired: false });
      for (const p of points) await addPoint(c, a, { branchId, name: p.name, kind: p.kind, minC: p.min ?? null, maxC: p.max ?? null, times: p.times });
      await audit(c, { ...meta(req, a), action: "hygiene.starter_added", targetType: "branch", targetId: branchId, metadata: { template, replace } });
      await c.query("UPDATE branches SET industry = $2 WHERE id = $1", [branchId, template]);
    });
    return reply.status(201).send({ items: items.length, points: points.length });
  });

  /** Adds an extra ready-made list to a branch. Tasks with the same name are not added twice; nothing is removed. */
  app.post("/packs", async (req, reply) => {
    const a = requireTenantPermission(req, "hygiene.manage");
    const { branchId, pack } = z.object({ branchId: uuid, pack: z.enum(Object.keys(PACKS) as [keyof typeof PACKS]) }).parse(req.body);
    const added = await db.tx(dbContext(a), async (c) => {
      await branch(c, a, branchId);
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('hygiene-starter:' || $1, 0))", [branchId]);
      const names = async (table: string, col: string) => new Set((await c.query(`SELECT ${col} AS n FROM ${table} WHERE branch_id = $1 AND deleted_at IS NULL`, [branchId])).rows.map((r) => String(r.n).toLowerCase()));
      const hasItem = await names("hygiene_checklist_items", "title"), hasPoint = await names("hygiene_temperature_points", "name");
      const items = PACKS[pack].items.filter((i) => !hasItem.has(i.title.toLowerCase()));
      const points = PACKS[pack].points.filter((p) => !hasPoint.has(p.name.toLowerCase()));
      await room(c, "hygiene_checklist_items", items.length);
      await room(c, "hygiene_temperature_points", points.length);
      for (const i of items) await addItem(c, a, { branchId, category: i.category, title: i.title, dueTime: i.due, days: i.days ?? [1, 2, 3, 4, 5, 6, 7], photoRequired: false });
      for (const p of points) await addPoint(c, a, { branchId, name: p.name, kind: p.kind, minC: p.min ?? null, maxC: p.max ?? null, times: p.times });
      if (items.length || points.length) await audit(c, { ...meta(req, a), action: "hygiene.pack_added", targetType: "branch", targetId: branchId, metadata: { pack, items: items.length, points: points.length } });
      return { items: items.length, points: points.length };
    });
    return reply.status(201).send(added);
  });
}
