/**
 * Fix-it tasks (/api/tenant/tasks): a problem becomes a job with a person, a deadline and an "after" photo.
 *
 *  - reports.view                    read tasks of the cameras and locations the person may see
 *  - alerts.manage / hygiene.record  give, take, comment on and finish tasks
 *  - hygiene.manage (Client Admins, Location Managers), or whoever gave the task: change, check and cancel
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { dbContext, requireTenantPermission, type Auth } from "../auth/context.js";
import { storeSnapshot } from "../alerts/service.js";
import { photoDays, readPhoto } from "../hygiene/service.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { canCheck, canManage, canWork, dueText, taskEvent, taskPeople, tellTask, viewerOf, visibleTask } from "../tasks/service.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const text = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const dueAt = z.string().datetime({ offset: true }).transform((v) => new Date(v))
  .refine((d) => d.getTime() > Date.now() - 60_000, "The due time has already passed").refine((d) => d.getTime() < Date.now() + 366 * 86_400_000, "The due time is too far away").nullable();
const fields = {
  title: z.string().trim().min(2).max(200), details: text(1000), priority: z.enum(["critical", "high", "medium", "low"]),
  assigneeId: uuid.nullable(), dueAt, photoRequired: z.boolean(),
};
const createBody = z.object({
  source: z.enum(["manual", "alert", "checklist", "temperature", "photo"]).default("manual"), sourceId: uuid.nullish(), branchId: uuid.nullish(),
  title: fields.title, details: fields.details, priority: fields.priority.default("medium"), assigneeId: fields.assigneeId.default(null), dueAt: fields.dueAt.default(null), photoRequired: fields.photoRequired.default(false),
});
type Source = z.infer<typeof createBody>["source"];
type Place = { branch_id: string; camera_id: string | null; media_key: string | null };

/** The record a task is about: where it happened and its photo. $1 = its id. */
const SOURCE_SQL: Record<Exclude<Source, "manual">, string> = {
  alert: "SELECT cam.branch_id, al.camera_id, al.snapshot_object_key AS media_key FROM alerts al JOIN cameras cam ON cam.id = al.camera_id WHERE al.id = $1",
  photo: "SELECT cam.branch_id, p.camera_id, p.media_key FROM hygiene_photos p JOIN cameras cam ON cam.id = p.camera_id WHERE p.id = $1",
  checklist: "SELECT i.branch_id, NULL::uuid AS camera_id, e.media_key FROM hygiene_checklist_entries e JOIN hygiene_checklist_items i ON i.id = e.item_id WHERE e.id = $1",
  temperature: "SELECT p.branch_id, NULL::uuid AS camera_id, NULL AS media_key FROM hygiene_temperature_logs l JOIN hygiene_temperature_points p ON p.id = l.point_id WHERE l.id = $1",
};
const COLS = `t.id, t.source, t.source_id, t.title, t.details, t.priority, t.photo_required, t.status, t.due_at, t.done_at, t.done_note, t.closed_at, t.created_at, t.branch_id, t.camera_id,
  t.assigned_to, t.created_by, t.done_by, b.name AS branch, cam.name AS camera, ua.full_name AS assigned_name, uc.full_name AS created_name, ud.full_name AS done_name, ux.full_name AS closed_name,
  (t.status = 'open' AND t.due_at < now()) IS TRUE AS overdue, t.before_media_key IS NOT NULL AS had_before, t.after_media_key IS NOT NULL AS had_after`;
const FROM = `FROM tasks t JOIN branches b ON b.id = t.branch_id LEFT JOIN cameras cam ON cam.id = t.camera_id LEFT JOIN tenant_users ua ON ua.id = t.assigned_to
  LEFT JOIN tenant_users uc ON uc.id = t.created_by LEFT JOIN tenant_users ud ON ud.id = t.done_by LEFT JOIN tenant_users ux ON ux.id = t.closed_by`;
const TABS = { open: "t.status = 'open'", overdue: "t.status = 'open' AND t.due_at < now()", done: "t.status = 'done'", closed: "t.status IN ('approved', 'cancelled')", all: "true" } as const;
const MAX_LIST = 200;

export default async function taskRoutes(app: FastifyInstance) {
  const { db, config } = app.deps;
  const meta = (req: FastifyRequest, a: Auth) => ({ tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null });
  const worker = (req: FastifyRequest) => {
    const a = requireTenantPermission(req, "reports.view");
    if (!canWork(a)) throw forbidden();
    return a;
  };
  async function load(c: pg.PoolClient, a: Auth, id: string, lock = false) {
    const t = (await c.query(`SELECT ${COLS}, t.before_media_key, t.after_media_key ${FROM} WHERE t.id = $1 AND ${visibleTask("$2")} ${lock ? "FOR UPDATE OF t" : ""}`, [id, viewerOf(a)])).rows[0];
    if (!t) throw notFound("Task not found");
    return t;
  }
  /** Checks that the caller may see the place, and returns it. */
  async function place(c: pg.PoolClient, a: Auth, source: Source, sourceId: string | null | undefined, branchId: string | null | undefined): Promise<Place> {
    if (source !== "manual" && !a.permissions.has(source === "alert" ? "alerts.manage" : "hygiene.record")) throw forbidden();
    if ((source === "manual") !== !sourceId) throw badRequest("The problem this task is about is missing.");
    const p: Place | undefined = source === "manual"
      ? (branchId ? { branch_id: branchId, camera_id: null, media_key: null } : undefined) : (await c.query(SOURCE_SQL[source], [sourceId])).rows[0];
    if (!p) throw source === "manual" ? badRequest("Choose a location") : notFound("This record was not found");
    const ok = (await c.query(`SELECT 1 FROM branches b WHERE b.id = $1 AND ($3::uuid IS NULL OR CASE WHEN $2::uuid IS NOT NULL
      THEN EXISTS (SELECT 1 FROM user_visible_cameras WHERE user_id = $3 AND camera_id = $2) ELSE EXISTS (SELECT 1 FROM user_visible_branches WHERE user_id = $3 AND branch_id = $1) END)`,
      [p.branch_id, p.camera_id, viewerOf(a)])).rowCount;
    if (!ok) throw notFound("This record was not found");
    return p;
  }
  const personFor = async (c: pg.PoolClient, p: { branch_id: string; camera_id: string | null }, id: string) => {
    const person = (await taskPeople(c, p.branch_id, p.camera_id)).find((x) => x.id === id);
    if (!person) throw badRequest("This person cannot do tasks at this location.", "not_assignable");
    return person;
  };

  app.get("/", async (req) => {
    const a = requireTenantPermission(req, "reports.view");
    const q = z.object({ show: z.enum(["open", "overdue", "done", "closed", "all"]).default("open"), mine: z.enum(["0", "1"]).default("0"), branchId: uuid.optional(), alertId: uuid.optional() }).parse(req.query);
    return db.tx(dbContext(a), async (c) => {
      const scope = `${visibleTask("$1")} AND ($2::uuid IS NULL OR t.branch_id = $2)`, args = [viewerOf(a), q.branchId ?? null];
      const rows = (await c.query(`SELECT ${COLS} ${FROM} WHERE ${scope} AND ${TABS[q.show]} AND ($3::uuid IS NULL OR t.assigned_to = $3) AND ($4::uuid IS NULL OR (t.source = 'alert' AND t.source_id = $4))
        ORDER BY ${["open", "overdue"].includes(q.show) ? "t.due_at NULLS LAST, t.created_at" : "coalesce(t.closed_at, t.done_at, t.created_at) DESC"}, t.id LIMIT ${MAX_LIST + 1}`,
        [...args, q.mine === "1" ? a.userId : null, q.alertId ?? null])).rows;
      const counts = (await c.query(`SELECT count(*) FILTER (WHERE ${TABS.open})::int AS open, count(*) FILTER (WHERE ${TABS.overdue})::int AS overdue, count(*) FILTER (WHERE ${TABS.done})::int AS done,
        count(*) FILTER (WHERE t.status = 'open' AND t.assigned_to = $3)::int AS mine, count(*) FILTER (WHERE t.status = 'approved' AND t.closed_at > now() - interval '30 days')::int AS approved_30d
        FROM tasks t WHERE ${scope}`, [...args, a.userId])).rows[0];
      const branches = (await c.query("SELECT id, name FROM branches WHERE $1::uuid IS NULL OR id IN (SELECT branch_id FROM user_visible_branches WHERE user_id = $1) ORDER BY name", [viewerOf(a)])).rows;
      return { tasks: rows.slice(0, MAX_LIST), more: rows.length > MAX_LIST, counts, branches, canWork: canWork(a) };
    });
  });

  /** Who may do a task at a place (for the form). */
  app.get("/people", async (req) => {
    const a = worker(req);
    const q = createBody.pick({ source: true, sourceId: true, branchId: true }).parse(req.query);
    return db.tx(dbContext(a), async (c) => {
      const p = await place(c, a, q.source, q.sourceId, q.branchId);
      return { people: (await taskPeople(c, p.branch_id, p.camera_id)).map((x) => ({ id: x.id, name: x.full_name })) };
    });
  });

  app.get("/:id", async (req) => {
    const a = requireTenantPermission(req, "reports.view");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const { before_media_key: before, after_media_key: after, ...t } = await load(c, a, id);
      const kept = new Set((await c.query("SELECT key FROM media_objects WHERE key = ANY($1::text[]) AND expires_at > now()", [[before, after].filter(Boolean)])).rows.map((r) => r.key));
      const events = (await c.query(`SELECT e.id, e.action, e.note, e.created_at, u.full_name AS actor FROM task_events e LEFT JOIN tenant_users u ON u.id = e.actor_user_id
        WHERE e.task_id = $1 ORDER BY e.created_at, e.id`, [id])).rows;
      await c.query("UPDATE notifications SET status = 'read', read_at = now() WHERE task_id = $1 AND user_id = $2 AND channel = 'in_app' AND read_at IS NULL", [id, a.userId]);
      return { task: { ...t, has_before: kept.has(before), has_after: kept.has(after) }, events, photoDays: await photoDays(c, a.tenantId),
        canWork: canWork(a), canManage: canManage(a, t as never), canCheck: canCheck(a, t as never),
        people: canWork(a) ? (await taskPeople(c, t.branch_id, t.camera_id)).map((x) => ({ id: x.id, name: x.full_name })) : [] };
    });
  });

  app.get("/:id/photo/:which", async (req, reply) => {
    const a = requireTenantPermission(req, "reports.view");
    const { id, which } = idParam.extend({ which: z.enum(["before", "after"]) }).parse(req.params);
    const jpeg = await db.tx(dbContext(a), async (c) => readPhoto(c, (await load(c, a, id))[`${which}_media_key`], app.deps.objects));
    if (!jpeg) throw notFound("Photo not found or deleted after the retention period");
    // Not cached: a second "after" photo has the same address.
    return reply.header("content-type", "image/jpeg").header("cache-control", "private, no-store").header("x-content-type-options", "nosniff").header("content-disposition", "inline").send(jpeg);
  });

  app.post("/", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = worker(req);
    const b = createBody.parse(req.body);
    const id = await db.tx(dbContext(a), async (c) => {
      const p = await place(c, a, b.source, b.sourceId, b.branchId);
      const person = b.assigneeId ? await personFor(c, p, b.assigneeId) : null;
      const t = (await c.query(`
        INSERT INTO tasks (tenant_id, branch_id, camera_id, source, source_id, title, details, priority, photo_required, assigned_to, due_at, before_media_key, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        ON CONFLICT (tenant_id, source, source_id) WHERE source_id IS NOT NULL AND status IN ('open', 'done') DO NOTHING RETURNING id`,
        [a.tenantId, p.branch_id, p.camera_id, b.source, b.sourceId ?? null, b.title, b.details, b.priority, b.photoRequired, b.assigneeId, b.dueAt, p.media_key, a.userId])).rows[0];
      if (!t) throw conflict("There is already a task for this problem.", "task_exists");
      await taskEvent(c, a.tenantId, t.id, a.userId, "created", person ? `For ${person.full_name}` : null);
      if (person && person.id !== a.userId) await tellTask(c, a.tenantId, t.id, [person], "task.assigned", `Task for you: ${b.title}`, `${a.fullName} asked you to fix this.${dueText(b.dueAt)}`, config.APP_ORIGIN);
      await audit(c, { ...meta(req, a), action: "task.created", targetType: "task", targetId: t.id, metadata: { source: b.source, sourceId: b.sourceId ?? null } });
      return t.id as string;
    });
    return reply.status(201).send({ id });
  });

  app.patch("/:id", async (req) => {
    const a = worker(req);
    const { id } = idParam.parse(req.params);
    const b = z.object(fields).partial().parse(req.body);
    // "details" turns a missing value into null, so ask the request itself what was sent.
    const sent = new Set(Object.keys((req.body ?? {}) as object).filter((k) => k in fields));
    if (!sent.size) throw badRequest("Nothing to change");
    return db.tx(dbContext(a), async (c) => {
      const t = await load(c, a, id, true);
      const takesIt = sent.size === 1 && b.assigneeId === a.userId;
      if (!canManage(a, t) && !takesIt) throw forbidden();
      if (t.status !== "open") throw conflict("This task is not open any more.", "task_not_open");
      const reassign = sent.has("assigneeId") && b.assigneeId !== t.assigned_to;
      const person = reassign && b.assigneeId ? await personFor(c, t, b.assigneeId) : null;
      const v = (k: keyof typeof fields, old: unknown) => (sent.has(k) ? b[k] : old);
      await c.query(`UPDATE tasks SET title = $2, details = $3, priority = $4, assigned_to = $5, photo_required = $6,
          reminded_at = CASE WHEN due_at IS DISTINCT FROM $7::timestamptz THEN NULL ELSE reminded_at END, due_at = $7 WHERE id = $1`,
        [id, v("title", t.title), v("details", t.details), v("priority", t.priority), v("assigneeId", t.assigned_to), v("photoRequired", t.photo_required), v("dueAt", t.due_at)]);
      if (reassign) {
        await taskEvent(c, a.tenantId, id, a.userId, person ? "assigned" : "unassigned", person ? `To ${person.full_name}` : null);
        if (person && person.id !== a.userId) await tellTask(c, a.tenantId, id, [person], "task.assigned", `Task for you: ${v("title", t.title)}`, `${a.fullName} asked you to fix this.${dueText(v("dueAt", t.due_at) as Date)}`, config.APP_ORIGIN);
      }
      if ([...sent].some((k) => k !== "assigneeId")) await taskEvent(c, a.tenantId, id, a.userId, "edited");
      await audit(c, { ...meta(req, a), action: "task.updated", targetType: "task", targetId: id, metadata: { fields: [...sent] } });
      return { ok: true };
    });
  });

  app.post("/:id/done", { bodyLimit: 2_200_000 }, async (req) => {
    const a = worker(req);
    const { id } = idParam.parse(req.params);
    const b = z.object({ note: text(1000), photoJpeg: z.string().max(2_100_000).regex(/^[A-Za-z0-9+/]+=*$/, "Not a photo").optional() }).parse(req.body);
    const jpeg = b.photoJpeg ? Buffer.from(b.photoJpeg, "base64") : null;
    if (jpeg && (jpeg.length > 1_500_000 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8)) throw badRequest("The photo must be a JPEG under 1.5 MB.", "bad_photo");
    return db.tx(dbContext(a), async (c) => {
      const t = await load(c, a, id, true);
      if (t.status !== "open") throw conflict("This task is not open any more.", "task_not_open");
      if (t.photo_required && !jpeg) throw badRequest("This task needs a photo of the finished work.", "photo_required");
      const key = jpeg ? await storeSnapshot(c, a.tenantId, null, jpeg, await photoDays(c, a.tenantId), app.deps.objects, "staff_photo") : null;
      await c.query("UPDATE tasks SET status = 'done', done_by = $2, done_at = now(), done_note = $3, after_media_key = $4, assigned_to = coalesce(assigned_to, $2) WHERE id = $1", [id, a.userId, b.note, key]);
      await taskEvent(c, a.tenantId, id, a.userId, "done", b.note);
      const giver = (await taskPeople(c, t.branch_id, t.camera_id)).filter((p) => p.id === t.created_by && p.id !== a.userId);
      await tellTask(c, a.tenantId, id, giver, "task.done", `Ready to check: ${t.title}`, `${a.fullName} finished this at ${t.branch}. ${b.note ?? ""}`.trim(), config.APP_ORIGIN);
      await audit(c, { ...meta(req, a), action: "task.done", targetType: "task", targetId: id, metadata: { photo: !!key } });
      return { ok: true };
    });
  });

  app.post("/:id/review", async (req) => {
    const a = worker(req);
    const { id } = idParam.parse(req.params);
    const b = z.object({ result: z.enum(["approve", "send_back"]), note: text(1000), dueAt: dueAt.optional() })
      .refine((x) => x.result === "approve" || x.note, { message: "Write what is still wrong", path: ["note"] }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const t = await load(c, a, id, true);
      if (!canCheck(a, t)) throw forbidden();
      if (t.status !== "done") throw conflict("This task is not waiting for a check.", "task_not_done");
      if (b.result === "approve") {
        await c.query("UPDATE tasks SET status = 'approved', closed_by = $2, closed_at = now() WHERE id = $1", [id, a.userId]);
      } else {
        await c.query(`UPDATE tasks SET status = 'open', reminded_at = CASE WHEN $2::timestamptz IS NULL THEN reminded_at END, due_at = coalesce($2, due_at) WHERE id = $1`, [id, b.dueAt ?? null]);
        const doer = (await taskPeople(c, t.branch_id, t.camera_id)).filter((p) => p.id === t.assigned_to && p.id !== a.userId);
        await tellTask(c, a.tenantId, id, doer, "task.sent_back", `Please fix again: ${t.title}`, `${a.fullName}: ${b.note}${dueText(b.dueAt ?? null)}`, config.APP_ORIGIN);
      }
      const action = b.result === "approve" ? "approved" : "sent_back";
      await taskEvent(c, a.tenantId, id, a.userId, action, b.note);
      await audit(c, { ...meta(req, a), action: `task.${action}`, targetType: "task", targetId: id });
      return { ok: true };
    });
  });

  app.post("/:id/cancel", async (req) => {
    const a = worker(req);
    const { id } = idParam.parse(req.params);
    const { note } = z.object({ note: text(1000) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const t = await load(c, a, id, true);
      if (!canManage(a, t)) throw forbidden();
      if (!["open", "done"].includes(t.status)) throw conflict("This task is already closed.", "task_closed");
      await c.query("UPDATE tasks SET status = 'cancelled', closed_by = $2, closed_at = now() WHERE id = $1", [id, a.userId]);
      await taskEvent(c, a.tenantId, id, a.userId, "cancelled", note);
      await audit(c, { ...meta(req, a), action: "task.cancelled", targetType: "task", targetId: id });
      return { ok: true };
    });
  });

  app.post("/:id/comments", async (req) => {
    const a = worker(req);
    const { id } = idParam.parse(req.params);
    const { note } = z.object({ note: z.string().trim().min(1).max(1000) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await load(c, a, id);
      await taskEvent(c, a.tenantId, id, a.userId, "comment", note);
      return { ok: true };
    });
  });
}
