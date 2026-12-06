/**
 * Reports: client reports (/api/tenant/reports) and platform reports (/api/platform/reports).
 *
 * Client reports need `reports.view`. The tenant always comes from the session and RLS scopes
 * every query; Client Viewers are further limited to the cameras granted to them. A branch or
 * camera outside the caller's scope answers 404, never an empty report.
 * Exports (CSV, XLSX, PDF) are rate limited and audited.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { dbContext, requireSuperAdmin, requireTenantPermission, type Auth } from "../auth/context.js";
import { SYSTEM_CONTEXT } from "../db.js";
import { audit } from "../lib/audit.js";
import { badRequest, notFound } from "../lib/errors.js";
import { CONTENT_TYPES, render, type ExportFormat, type ReportDoc } from "../reports/export.js";
import { alertsDoc, camerasDoc, periodLabel, platformDoc, summaryDoc } from "../reports/documents.js";
import { alertLog, cameraRows, cameraTimeline, platformSummary, tenantSummary, type Filter } from "../reports/queries.js";
import { istDay } from "../workers/rollup.js";

export const MAX_RANGE_DAYS = 366;
export const EXPORT_ROW_LIMIT = { csv: 50_000, xlsx: 50_000, pdf: 2_000 } as const;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const rangeQuery = z.object({ from: date.optional(), to: date.optional() });
const filterQuery = rangeQuery.extend({
  branchId: z.string().uuid().optional().or(z.literal("")).transform((v) => v || null),
  cameraId: z.string().uuid().optional().or(z.literal("")).transform((v) => v || null),
});
const format = z.enum(["csv", "xlsx", "pdf"]);

/** Validates an India-day range; defaults to the last 30 days. */
export function parseRange(q: { from?: string; to?: string }, now = new Date()) {
  const today = istDay(now);
  const to = q.to ?? today;
  const from = q.from ?? istDay(new Date(`${to}T12:00:00Z`), -29).slice(0, 10);
  const f = new Date(`${from}T00:00:00Z`), t = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || f.toISOString().slice(0, 10) !== from || t.toISOString().slice(0, 10) !== to) {
    throw badRequest("Dates must be real calendar dates (YYYY-MM-DD).");
  }
  if (f > t) throw badRequest("The start date must be on or before the end date.");
  if (to > istDay(now, 1)) throw badRequest("The end date cannot be in the future.");
  const days = Math.round((t.getTime() - f.getTime()) / 86400_000) + 1;
  if (days > MAX_RANGE_DAYS) throw badRequest(`Choose a period of at most ${MAX_RANGE_DAYS} days.`);
  return { from, to, days };
}

async function send(reply: FastifyReply, doc: ReportDoc, fmt: ExportFormat, name: string, csvSection: number, footer: string) {
  const body = await render(doc, fmt, csvSection, footer);
  return reply
    .header("content-type", CONTENT_TYPES[fmt])
    .header("content-disposition", `attachment; filename="${name}.${fmt}"`)
    .header("cache-control", "no-store")
    .header("x-content-type-options", "nosniff")
    .send(body);
}

const EXPORT_LIMIT = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

export async function tenantReportRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  /** Builds the filter and checks branch/camera are inside the caller's scope. */
  async function filterFor(a: Auth, q: z.infer<typeof filterQuery>) {
    const r = parseRange(q);
    const f: Filter = { from: r.from, to: r.to, branchId: q.branchId, cameraId: q.cameraId,
      viewerUserId: a.role === "client_viewer" ? a.userId : null };
    const labels: string[] = [];
    await db.tx(dbContext(a), async (c) => {
      if (f.branchId) {
        const b = (await c.query("SELECT name FROM branches WHERE id = $1", [f.branchId])).rows[0];
        if (!b) throw notFound("Branch not found");
        if (f.viewerUserId) {
          const ok = (await c.query("SELECT 1 FROM cameras c JOIN user_camera_grants g ON g.camera_id = c.id AND g.user_id = $2 WHERE c.branch_id = $1 LIMIT 1", [f.branchId, f.viewerUserId])).rowCount;
          if (!ok) throw notFound("Branch not found");
        }
        labels.push(`Branch: ${b.name}`);
      }
      if (f.cameraId) {
        const cam = (await c.query(
          `SELECT c.name FROM cameras c WHERE c.id = $1 AND ($2::uuid IS NULL OR c.id IN (SELECT camera_id FROM user_camera_grants WHERE user_id = $2))`,
          [f.cameraId, f.viewerUserId])).rows[0];
        if (!cam) throw notFound("Camera not found");
        labels.push(`Camera: ${cam.name}`);
      }
    });
    if (!labels.length) labels.push(f.viewerUserId ? "Cameras shared with you" : "All branches and cameras");
    return { f, scope: labels.join(" · ") };
  }

  app.get("/filters", async (req) => {
    const a = requireTenantPermission(req, "reports.view");
    const viewer = a.role === "client_viewer" ? a.userId : null;
    return db.tx(dbContext(a), async (c) => {
      const cameras = (await c.query(`
        SELECT c.id, c.name, c.branch_id FROM cameras c
        WHERE c.deleted_at IS NULL AND ($1::uuid IS NULL OR c.id IN (SELECT camera_id FROM user_camera_grants WHERE user_id = $1))
        ORDER BY c.name`, [viewer])).rows;
      const branchIds = new Set(cameras.map((x) => x.branch_id));
      const branches = (await c.query("SELECT id, name FROM branches ORDER BY name")).rows
        .filter((b) => !viewer || branchIds.has(b.id));
      return { branches, cameras, today: istDay(new Date()), maxRangeDays: MAX_RANGE_DAYS };
    });
  });

  app.get("/summary", async (req) => {
    const a = requireTenantPermission(req, "reports.view");
    const { f, scope } = await filterFor(a, filterQuery.parse(req.query));
    const s = await db.tx(dbContext(a), (c) => tenantSummary(c, f, { usage: a.permissions.has("billing.manage") }));
    return { ...s, scope };
  });

  app.get("/cameras/:id/timeline", async (req) => {
    const a = requireTenantPermission(req, "reports.view");
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { f } = await filterFor(a, { ...filterQuery.parse(req.query), cameraId: id, branchId: null });
    return db.tx(dbContext(a), async (c) => {
      const camera = (await c.query(`
        SELECT c.id, c.name, c.location, c.status, c.protocol, c.connection_mode, c.manufacturer, c.model, c.ai_enabled,
               c.created_at, c.last_connected_at, c.last_health_check_at, c.deleted_at, b.id AS branch_id, b.name AS branch
        FROM cameras c JOIN branches b ON b.id = c.branch_id WHERE c.id = $1`, [id])).rows[0];
      const episodes = await cameraTimeline(c, id, f);
      return { camera, episodes, rawRetentionDays: 30 };
    });
  });

  app.get("/export", EXPORT_LIMIT, async (req, reply) => {
    const a = requireTenantPermission(req, "reports.view");
    const q = filterQuery.extend({ dataset: z.enum(["summary", "alerts", "cameras"]), format }).parse(req.query);
    const { f, scope } = await filterFor(a, q);
    const now = new Date();
    const period = periodLabel(f.from, f.to);
    const { doc, tenant } = await db.tx(dbContext(a), async (c) => {
      const tenant: string = (await c.query("SELECT name FROM tenants WHERE id = $1", [a.tenantId])).rows[0]?.name ?? "";
      let doc: ReportDoc, rows: number;
      if (q.dataset === "summary") {
        const s = await tenantSummary(c, f, { usage: a.permissions.has("billing.manage") });
        doc = summaryDoc(tenant, s, scope, now); rows = s.daily.length;
      } else if (q.dataset === "cameras") {
        const r = await cameraRows(c, f);
        doc = camerasDoc(tenant, r, period, scope, now); rows = r.length;
      } else {
        const limit = EXPORT_ROW_LIMIT[q.format];
        const log = await alertLog(c, f, limit);
        doc = alertsDoc(tenant, log, limit, period, scope, now); rows = log.rows.length;
      }
      await audit(c, { tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, action: "report.exported",
        targetType: "report", ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
        metadata: { dataset: q.dataset, format: q.format, from: f.from, to: f.to, branchId: f.branchId, cameraId: f.cameraId, rows } });
      return { doc, tenant };
    });
    return send(reply, doc, q.format, `lensmon-${q.dataset}-${f.from}_to_${f.to}`, 0,
      `${tenant} · ${scope} · Generated by Lensmon AI on ${now.toISOString().slice(0, 10)}. Confidential.`);
  });
}

export async function platformReportRoutes(app: FastifyInstance) {
  const { db } = app.deps;
  app.addHook("preHandler", async (req: FastifyRequest) => { requireSuperAdmin(req); });

  app.get("/summary", async (req) => {
    const r = parseRange(rangeQuery.parse(req.query));
    return db.tx(SYSTEM_CONTEXT, (c) => platformSummary(c, r.from, r.to));
  });

  app.get("/export", EXPORT_LIMIT, async (req, reply) => {
    const a = requireSuperAdmin(req);
    const q = rangeQuery.extend({ dataset: z.enum(["summary"]).default("summary"), format }).parse(req.query);
    const r = parseRange(q);
    const now = new Date();
    const doc = await db.tx(SYSTEM_CONTEXT, async (c) => {
      const s = await platformSummary(c, r.from, r.to);
      await audit(c, { tenantId: null, actorUserId: a.userId, actorRole: a.role, action: "platform.report_exported",
        targetType: "report", ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
        metadata: { format: q.format, from: r.from, to: r.to } });
      return platformDoc(s, now);
    });
    return send(reply, doc, q.format, `lensmon-platform-${r.from}_to_${r.to}`, 0,
      `Lensmon AI platform report · Generated on ${now.toISOString().slice(0, 10)}. Confidential.`);
  });
}
