/**
 * Privacy controls.
 *   /api/tenant/privacy    – summary, company data export (ZIP), company deletion request
 *   /api/auth/my-data      – any user's own data export (registered from privacyAuthRoutes)
 *   /api/platform/privacy  – Super Admin retention overview
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { dbContext, requireAuth, requireSuperAdmin, requireTenantPermission, type Auth } from "../auth/context.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict } from "../lib/errors.js";
import { companyExport, personalExport } from "../privacy/export.js";
import { retentionReview } from "../privacy/retention.js";
import { notifyStaff } from "./support.js";

const meta = (req: FastifyRequest, a: Auth) => ({
  tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
});
const stamp = (d: Date) => d.toISOString().slice(0, 10);
const zipHeaders = (name: string) => ({
  "content-type": "application/zip",
  "content-disposition": `attachment; filename="${name}"`,
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
});

export async function privacyTenantRoutes(app: FastifyInstance) {
  const { db, settings, config } = app.deps;

  app.get("/", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    const s = await settings.get();
    return db.tx(dbContext(a), async (c) => {
      const t = (await c.query("SELECT name, require_2fa FROM tenants WHERE id = $1", [a.tenantId])).rows[0];
      const request = (await c.query(
        `SELECT id, ticket_no, status, created_at FROM support_tickets
         WHERE category = 'account' AND subject LIKE 'Delete company account%' AND status IN ('open', 'pending')
         ORDER BY created_at DESC LIMIT 1`)).rows[0] ?? null;
      const [users] = (await c.query(
        "SELECT count(*)::int AS active, count(*) FILTER (WHERE totp_enabled)::int AS with_2fa FROM tenant_users WHERE deleted_at IS NULL AND status = 'active'")).rows;
      return {
        company: t.name,
        require2fa: t.require_2fa,
        users,
        deletionRequest: request,
        retention: {
          aiEventDays: s["ai.event_retention_days"],
          snapshotDays: s["evidence.default_snapshot_retention_days"],
          healthCheckDays: 30,
          notificationDays: s["privacy.notification_retention_days"],
          auditLogDays: s["audit.retention_days"],
          removedUserAnonymiseDays: s["privacy.deleted_user_anonymise_days"],
          restoreWindowDays: s["data.tenant_restore_window_days"],
          afterExpiryDays: s["data.retention_days_after_expiry"],
        },
      };
    });
  });

  app.get("/export", { config: { rateLimit: { max: 3, timeWindow: "1 hour" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "company.manage");
    const now = new Date();
    const out = await db.tx(dbContext(a), async (c) => {
      const r = await companyExport(c, a.tenantId, now);
      await audit(c, { ...meta(req, a), action: "privacy.company_exported", targetType: "tenant", targetId: a.tenantId,
        metadata: { files: r.counts, bytes: r.zip.length } });
      return r;
    });
    return reply.headers(zipHeaders(`lensmon-company-data-${stamp(now)}.zip`)).send(out.zip);
  });

  app.post("/deletion-request", { config: { rateLimit: { max: 3, timeWindow: "1 hour" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "company.manage");
    const body = z.object({
      confirmName: z.string().trim().max(200),
      reason: z.string().trim().max(2000).optional().default(""),
    }).parse(req.body);
    const t = await db.tx(dbContext(a), async (c) => {
      const tenant = (await c.query("SELECT name FROM tenants WHERE id = $1", [a.tenantId])).rows[0];
      if (body.confirmName.toLowerCase() !== String(tenant.name).trim().toLowerCase()) {
        throw badRequest("Type your company name exactly as shown to confirm.", "confirmation_mismatch");
      }
      const existing = (await c.query(
        "SELECT ticket_no FROM support_tickets WHERE category = 'account' AND subject LIKE 'Delete company account%' AND status IN ('open', 'pending')")).rows[0];
      if (existing) throw conflict(`A deletion request is already open (#${existing.ticket_no}).`, "deletion_request_open");
      const t = (await c.query(
        `INSERT INTO support_tickets (tenant_id, created_by, subject, category, priority)
         VALUES ($1, $2, $3, 'account', 'urgent') RETURNING id, tenant_id, ticket_no, subject, status, assigned_to, created_at`,
        [a.tenantId, a.userId, `Delete company account: ${tenant.name}`.slice(0, 200)])).rows[0];
      const text = [
        `${a.fullName} (Client Admin) asks Lensmon AI to delete this company account and its data.`,
        body.reason ? `Reason: ${body.reason}` : "",
        "Lensmon AI will confirm with you before deleting. After deletion the account can be restored for a limited time; then data is erased, except invoices and payment records that the law requires us to keep.",
      ].filter(Boolean).join("\n\n");
      await c.query("INSERT INTO support_ticket_messages (tenant_id, ticket_id, author_user_id, body) VALUES ($1, $2, $3, $4)",
        [a.tenantId, t.id, a.userId, text]);
      await audit(c, { ...meta(req, a), action: "privacy.deletion_requested", targetType: "support_ticket", targetId: t.id, metadata: { ticketNo: t.ticket_no } });
      return { ...t, text };
    });
    await notifyStaff(db, config.APP_ORIGIN, t, "Company deletion request", t.text, `support:new:${t.id}`, req.log);
    return reply.status(201).send({ ticket: { id: t.id, ticket_no: t.ticket_no } });
  });
}

export async function privacyAuthRoutes(app: FastifyInstance) {
  const { db } = app.deps;
  app.get("/my-data", { config: { rateLimit: { max: 5, timeWindow: "1 hour" } } }, async (req, reply) => {
    const a = requireAuth(req);
    const now = new Date();
    const out = await db.tx(dbContext(a), async (c) => {
      const r = await personalExport(c, a.userId, now);
      await audit(c, { ...meta(req, a), action: "privacy.personal_exported", targetType: "user", targetId: a.userId, metadata: { files: r.counts } });
      return r;
    });
    return reply.headers(zipHeaders(`lensmon-my-data-${stamp(now)}.zip`)).send(out.zip);
  });
}

export async function privacyPlatformRoutes(app: FastifyInstance) {
  const { db, settings } = app.deps;
  app.get("/retention", async (req) => {
    const a = requireSuperAdmin(req);
    const s = await settings.get();
    return db.tx(dbContext(a), async (c) => ({
      purgeQueue: (await c.query(
        "SELECT id, name, deleted_at, purge_after FROM tenants WHERE deleted_at IS NOT NULL AND purged_at IS NULL ORDER BY purge_after")).rows,
      purged: (await c.query("SELECT id, name, deleted_at, purged_at FROM tenants WHERE purged_at IS NOT NULL ORDER BY purged_at DESC LIMIT 50")).rows,
      expiredReview: await retentionReview(c, s["data.retention_days_after_expiry"]),
      retentionDaysAfterExpiry: s["data.retention_days_after_expiry"],
    }));
  });
}
