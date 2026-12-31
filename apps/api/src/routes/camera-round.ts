/**
 * Camera round (/api/tenant/camera-round): a person looks at the cameras one after another and marks each one
 * OK, or a problem with a reason. A problem becomes a fix-it task with the picture that was on screen.
 *
 *  - cameras.view                    see the list and today's marks, for the cameras the person may see
 *  - alerts.manage / hygiene.record  mark a camera
 *  - cameras.manage                  change the standard rules shown on the cameras
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { dbContext, requireTenantPermission, type Auth } from "../auth/context.js";
import { storeSnapshot } from "../alerts/service.js";
import { photoDays } from "../hygiene/service.js";
import { audit } from "../lib/audit.js";
import { badRequest, forbidden, notFound } from "../lib/errors.js";
import { canWork, taskEvent, taskPeople, tellTask, viewerOf } from "../tasks/service.js";
import { istDay } from "../workers/rollup.js";

const VISIBLE = "cam.deleted_at IS NULL AND ($1::uuid IS NULL OR cam.id IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = $1))";
const idParam = z.object({ id: z.string().uuid() });
const markBody = z.object({
  result: z.enum(["ok", "problem"]),
  reason: z.string().trim().max(500).nullish().transform((v) => v || null),
  assigneeId: z.string().uuid().nullish(),
  photoJpeg: z.string().max(2_100_000).regex(/^[A-Za-z0-9+/]+=*$/, "Not a photo").optional(),
}).refine((b) => b.result === "ok" || (b.reason?.length ?? 0) >= 2, { message: "Write what is wrong", path: ["reason"] });
/** Shown on every camera until the company changes the list. People check these; AI only watches the rules set up for it. */
const DEFAULT_RULES = [
  "Floor and tables are clean", "Nothing is left on machines", "Cap or hairnet is worn", "Full uniform is worn", "Closed kitchen shoes are worn", "Gloves are worn for ready-to-eat food",
  "Food is covered and off the floor", "Waste bins are closed and not overfull", "Exits and passages are clear", "Nobody eats, smokes or uses a phone while working with food",
  "Nobody stands in a danger area", "Camera picture is clear",
].map((text) => ({ text, cameraIds: null as string[] | null }));
type Standard = (typeof DEFAULT_RULES)[number];
const standards = async (c: pg.PoolClient): Promise<Standard[] | null> => (await c.query("SELECT rules FROM camera_standards")).rows[0]?.rules ?? null;
const standardsBody = z.object({ rules: z.array(z.object({ text: z.string().trim().min(2).max(120), cameraIds: z.array(z.string().uuid()).max(500).nullable() })).max(40) })
  .refine((b) => new Set(b.rules.map((r) => r.text.toLowerCase())).size === b.rules.length, "Two rules have the same text");
/** "Channel 2" comes before "Channel 10". */
const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export default async function cameraRoundRoutes(app: FastifyInstance) {
  const { db, config, objects } = app.deps;
  async function camera(c: pg.PoolClient, a: Auth, id: string): Promise<{ id: string; name: string; branch_id: string }> {
    const cam = (await c.query(`SELECT cam.id, cam.name, cam.branch_id FROM cameras cam WHERE ${VISIBLE} AND cam.id = $2`, [viewerOf(a), id])).rows[0];
    if (!cam) throw notFound("Camera not found");
    return cam;
  }

  app.get("/", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    return db.tx(dbContext(a), async (c) => {
      const rows = (await c.query(`
        SELECT cam.id, cam.name, cam.location, cam.status, cam.branch_id, b.name AS branch,
          (SELECT json_build_object('result', r.result, 'reason', r.reason, 'at', r.created_at, 'by', u.full_name, 'taskId', r.task_id)
            FROM camera_reviews r LEFT JOIN tenant_users u ON u.id = r.reviewed_by
            WHERE r.camera_id = cam.id AND r.created_at >= $2::date::timestamp AT TIME ZONE 'Asia/Kolkata' ORDER BY r.created_at DESC, r.id LIMIT 1) AS review,
          coalesce((SELECT json_agg(json_build_object('id', t.id, 'title', t.title, 'status', t.status, 'at', t.created_at) ORDER BY t.created_at DESC)
            FROM tasks t WHERE t.camera_id = cam.id AND t.status IN ('open', 'done') AND $3), '[]') AS tasks,
          coalesce((SELECT json_agg(json_build_object('id', r.id, 'name', r.name) ORDER BY r.created_at) FROM ai_rules r WHERE r.camera_id = cam.id AND r.deleted_at IS NULL AND r.is_enabled AND cam.ai_enabled), '[]') AS ai_rules
        FROM cameras cam JOIN branches b ON b.id = cam.branch_id WHERE ${VISIBLE}`, [viewerOf(a), istDay(new Date()), a.permissions.has("reports.view")])).rows;
      rows.sort((x, y) => byName.compare(x.branch, y.branch) || byName.compare(x.name, y.name) || (x.id < y.id ? -1 : 1));
      const rules = (await standards(c)) ?? DEFAULT_RULES;
      for (const r of rows) r.rules = rules.filter((x) => !x.cameraIds || x.cameraIds.includes(r.id)).map((x) => x.text);
      return { cameras: rows, canMark: canWork(a), photoDays: await photoDays(c, a.tenantId!) };
    });
  });

  app.get("/standards", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    return db.tx(dbContext(a), async (c) => {
      const own = await standards(c);
      const cameras = (await c.query("SELECT cam.id, cam.name, b.name AS branch FROM cameras cam JOIN branches b ON b.id = cam.branch_id WHERE cam.deleted_at IS NULL")).rows
        .sort((x, y) => byName.compare(x.branch, y.branch) || byName.compare(x.name, y.name));
      const live = new Set(cameras.map((x) => x.id));
      return { rules: (own ?? DEFAULT_RULES).map((r) => ({ ...r, cameraIds: r.cameraIds?.filter((x) => live.has(x)) ?? null })), defaults: DEFAULT_RULES, cameras };
    });
  });

  app.put("/standards", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { rules } = standardsBody.parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const ids = [...new Set(rules.flatMap((r) => r.cameraIds ?? []))];
      const found = (await c.query("SELECT 1 FROM cameras WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL", [ids])).rowCount;
      if (found !== ids.length) throw badRequest("One of the chosen cameras was not found.", "camera_not_found");
      await c.query(`INSERT INTO camera_standards (tenant_id, rules, updated_by) VALUES ($1, $2, $3)
        ON CONFLICT (tenant_id) DO UPDATE SET rules = excluded.rules, updated_by = excluded.updated_by, updated_at = now()`, [a.tenantId, JSON.stringify(rules), a.userId]);
      await audit(c, { tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
        action: "camera.standards_updated", targetType: "tenant", targetId: a.tenantId!, metadata: { rules: rules.length } });
      return { ok: true };
    });
  });

  /** Who may fix a problem seen on this camera. */
  app.get("/:id/people", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    if (!canWork(a)) throw forbidden();
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const cam = await camera(c, a, id);
      return { people: (await taskPeople(c, cam.branch_id, id)).map((p) => ({ id: p.id, name: p.full_name })) };
    });
  });

  app.post("/:id", { bodyLimit: 2_200_000, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "cameras.view");
    if (!canWork(a)) throw forbidden();
    const { id } = idParam.parse(req.params);
    const b = markBody.parse(req.body);
    const jpeg = b.result === "problem" && b.photoJpeg ? Buffer.from(b.photoJpeg, "base64") : null;
    if (jpeg && (jpeg.length > 1_500_000 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8)) throw badRequest("The photo must be a JPEG under 1.5 MB.", "bad_photo");
    const taskId = await db.tx(dbContext(a), async (c) => {
      const cam = await camera(c, a, id), reviewId = randomUUID(), tenantId = a.tenantId!;
      let task: string | null = null;
      if (b.result === "problem") {
        const reason = b.reason!, line = reason.replace(/\s+/g, " "), title = line.length > 200 ? `${line.slice(0, 199)}…` : line;
        const person = b.assigneeId ? (await taskPeople(c, cam.branch_id, id)).find((p) => p.id === b.assigneeId) : null;
        if (b.assigneeId && !person) throw badRequest("This person cannot do tasks at this location.", "not_assignable");
        const key = jpeg ? await storeSnapshot(c, tenantId, id, jpeg, await photoDays(c, tenantId), objects, "staff_photo") : null;
        task = (await c.query(`INSERT INTO tasks (tenant_id, branch_id, camera_id, source, source_id, title, details, priority, assigned_to, before_media_key, created_by)
          VALUES ($1, $2, $3, 'camera', $4, $5, $6, 'high', $7, $8, $9) RETURNING id`,
          [tenantId, cam.branch_id, id, reviewId, title, title === reason ? null : reason, person?.id ?? null, key, a.userId])).rows[0].id as string;
        await taskEvent(c, tenantId, task, a.userId, "created", person ? `For ${person.full_name}` : null);
        if (person && person.id !== a.userId) await tellTask(c, tenantId, task, [person], "task.assigned", `Task for you: ${title}`, `${a.fullName} saw this on ${cam.name} and asked you to fix it.`, config.APP_ORIGIN);
      }
      await c.query("INSERT INTO camera_reviews (id, tenant_id, camera_id, result, reason, task_id, reviewed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [reviewId, tenantId, id, b.result, b.result === "problem" ? b.reason : null, task, a.userId]);
      await audit(c, { tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
        action: "camera.reviewed", targetType: "camera", targetId: id, metadata: { result: b.result, taskId: task } });
      return task;
    });
    return reply.status(201).send({ taskId });
  });
}
