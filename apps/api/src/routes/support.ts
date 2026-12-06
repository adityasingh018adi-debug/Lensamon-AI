/**
 * Support tickets between clients and Lensmon AI.
 *
 * Client side (/api/tenant/support), permission `support.manage` (Client Admins; Viewers only if
 * granted): open tickets, reply, close. RLS hides internal staff notes, and a trigger stops a client
 * context from assigning tickets or changing priority (migration 0011).
 * Platform side (/api/platform/support), Super Admin: queue, replies, internal notes, status,
 * priority and assignment.
 * Emails go through the notifications queue (sent by the worker with retries).
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { dbContext, requireSuperAdmin, requireTenantPermission, type Auth } from "../auth/context.js";
import { SYSTEM_CONTEXT, type Db } from "../db.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";

const CATEGORIES = ["general", "camera", "billing", "ai", "account", "bug"] as const;
const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
const STATUSES = ["open", "pending", "resolved", "closed"] as const;

const idParam = z.object({ id: z.string().uuid() });
const body = z.string().trim().min(1, "Write a message").max(10_000);
const listQuery = z.object({
  status: z.enum([...STATUSES, "active", "all"]).default("active"),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export const ticketRef = (no: number | string) => `#${no}`;
const clip = (s: string, n = 2000) => (s.length > n ? `${s.slice(0, n)}…` : s);

type Mail = { tenantId: string; userId: string | null; to: string; subject: string; text: string; key: string };

async function queueMail(c: pg.PoolClient, m: Mail[]) {
  for (const x of m) {
    await c.query(
      `INSERT INTO notifications (tenant_id, user_id, channel, template, recipient, subject, body, status, dedup_key)
       VALUES ($1, $2, 'email', 'support', $3, $4, $5, 'pending', $6) ON CONFLICT DO NOTHING`,
      [x.tenantId, x.userId, x.to, x.subject, x.text, x.key]);
  }
}

/** Active Super Admins: the assignee if there is one, else all of them. */
async function staffRecipients(c: pg.PoolClient, assignedTo: string | null) {
  const rows = (await c.query(
    `SELECT id, email FROM tenant_users WHERE role = 'super_admin' AND status = 'active' AND deleted_at IS NULL
       AND ($1::uuid IS NULL OR id = $1) ORDER BY created_at`, [assignedTo])).rows;
  if (rows.length || !assignedTo) return rows;
  return staffRecipients(c, null);
}

/** The client user who opened the ticket if still active and allowed, else the Client Admins. */
async function clientRecipients(c: pg.PoolClient, tenantId: string, createdBy: string | null) {
  const rows = (await c.query(
    `SELECT id, email FROM tenant_users
     WHERE tenant_id = $1 AND status = 'active' AND deleted_at IS NULL
       AND (role = 'client_admin' OR (role = 'client_viewer' AND extra_permissions ? 'support.manage'))
       AND ($2::uuid IS NULL OR id = $2)`, [tenantId, createdBy])).rows;
  if (rows.length || !createdBy) return rows;
  return clientRecipients(c, tenantId, null);
}

export async function notifyStaff(db: Db, origin: string, t: { id: string; tenant_id: string; ticket_no: number; subject: string; assigned_to: string | null }, what: string, text: string, key: string, log: FastifyRequest["log"]) {
  try {
    await db.tx(SYSTEM_CONTEXT, async (c) => {
      const tenant = (await c.query("SELECT name FROM tenants WHERE id = $1", [t.tenant_id])).rows[0]?.name ?? "";
      const to = await staffRecipients(c, t.assigned_to);
      await queueMail(c, to.map((u) => ({
        tenantId: t.tenant_id, userId: null, to: u.email, key: `${key}:${u.id}`,
        subject: `[Lensmon AI support] ${what} ${ticketRef(t.ticket_no)}: ${t.subject}`.slice(0, 200),
        text: `${what} from ${tenant}.\n\n${ticketRef(t.ticket_no)} ${t.subject}\n\n${clip(text)}\n\nOpen the ticket: ${origin}/admin/support/${t.id}\n`,
      })));
    });
  } catch (err) {
    log.warn({ err, ticketId: t.id }, "could not queue support email to staff");
  }
}

function clientMail(origin: string, t: { id: string; tenant_id: string; ticket_no: number; subject: string }, to: { id: string; email: string }[], subject: string, text: string, key: string): Mail[] {
  return to.map((u) => ({
    tenantId: t.tenant_id, userId: u.id, to: u.email, key: `${key}:${u.id}`,
    subject: `${subject} ${ticketRef(t.ticket_no)}: ${t.subject}`.slice(0, 200),
    text: `${text}\n\nView the ticket: ${origin}/app/support/${t.id}\n\nLensmon AI support`,
  }));
}

const meta = (req: FastifyRequest, a: Auth) => ({ actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null });

// ======================================================================== client
export async function supportTenantRoutes(app: FastifyInstance) {
  const { db, config } = app.deps;

  app.get("/tickets", async (req) => {
    const a = requireTenantPermission(req, "support.manage");
    const q = listQuery.parse(req.query);
    return db.tx(dbContext(a), async (c) => {
      const rows = (await c.query(`
        SELECT t.id, t.ticket_no, t.subject, t.category, t.priority, t.status, t.created_at, t.last_message_at, t.last_message_by,
               u.full_name AS created_by_name,
               (SELECT count(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id)::int AS messages
        FROM support_tickets t LEFT JOIN tenant_users u ON u.id = t.created_by
        WHERE ($1 = 'all' OR ($1 = 'active' AND t.status IN ('open', 'pending')) OR t.status = $1)
        ORDER BY t.last_message_at DESC LIMIT 50 OFFSET $2`, [q.status, (q.page - 1) * 50])).rows;
      const [counts] = (await c.query(`
        SELECT count(*) FILTER (WHERE status IN ('open', 'pending'))::int AS active,
               count(*) FILTER (WHERE status = 'pending')::int AS awaiting_you,
               count(*)::int AS total FROM support_tickets`)).rows;
      return { tickets: rows, counts };
    });
  });

  app.post("/tickets", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "support.manage");
    const b = z.object({
      subject: z.string().trim().min(3, "Write a short subject").max(200),
      category: z.enum(CATEGORIES).default("general"),
      priority: z.enum(PRIORITIES).default("normal"),
      body,
    }).parse(req.body);
    const t = await db.tx(dbContext(a), async (c) => {
      const open = (await c.query("SELECT count(*)::int AS n FROM support_tickets WHERE status IN ('open', 'pending')")).rows[0].n;
      if (open >= 50) throw conflict("You have 50 open tickets. Close some before opening more.");
      const t = (await c.query(
        `INSERT INTO support_tickets (tenant_id, created_by, subject, category, priority)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, tenant_id, ticket_no, subject, status, assigned_to, created_at`,
        [a.tenantId, a.userId, b.subject, b.category, b.priority])).rows[0];
      await c.query("INSERT INTO support_ticket_messages (tenant_id, ticket_id, author_user_id, body) VALUES ($1, $2, $3, $4)",
        [a.tenantId, t.id, a.userId, b.body]);
      await audit(c, { tenantId: a.tenantId, ...meta(req, a), action: "support.ticket_opened", targetType: "support_ticket", targetId: t.id,
        metadata: { ticketNo: t.ticket_no, category: b.category, priority: b.priority } });
      return t;
    });
    await notifyStaff(db, config.APP_ORIGIN, t, `New ${b.priority === "urgent" ? "URGENT " : ""}ticket`,
      `${a.fullName} (${a.email}) wrote:\n\n${b.body}`, `support:new:${t.id}`, req.log);
    return reply.status(201).send({ ticket: t });
  });

  app.get("/tickets/:id", async (req) => {
    const a = requireTenantPermission(req, "support.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const ticket = (await c.query(`
        SELECT t.id, t.ticket_no, t.subject, t.category, t.priority, t.status, t.created_at, t.last_message_at,
               t.resolved_at, t.closed_at, u.full_name AS created_by_name
        FROM support_tickets t LEFT JOIN tenant_users u ON u.id = t.created_by WHERE t.id = $1`, [id])).rows[0];
      if (!ticket) throw notFound("Ticket not found");
      // Staff names are not shown to clients; RLS already removes internal notes.
      const messages = (await c.query(`
        SELECT m.id, m.body, m.created_at, m.author_kind,
               CASE WHEN m.author_kind = 'staff' THEN 'Lensmon AI support' ELSE coalesce(u.full_name, 'Former user') END AS author_name
        FROM support_ticket_messages m LEFT JOIN tenant_users u ON u.id = m.author_user_id
        WHERE m.ticket_id = $1 ORDER BY m.created_at, m.id`, [id])).rows;
      return { ticket, messages };
    });
  });

  app.post("/tickets/:id/messages", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "support.manage");
    const { id } = idParam.parse(req.params);
    const b = z.object({ body }).parse(req.body);
    const { t, msgId } = await db.tx(dbContext(a), async (c) => {
      const t = (await c.query("SELECT id, tenant_id, ticket_no, subject, status, assigned_to FROM support_tickets WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!t) throw notFound("Ticket not found");
      if (t.status === "closed") throw conflict("This ticket is closed. Open a new ticket if you still need help.");
      const msgId = (await c.query(
        "INSERT INTO support_ticket_messages (tenant_id, ticket_id, author_user_id, body) VALUES ($1, $2, $3, $4) RETURNING id",
        [a.tenantId, id, a.userId, b.body])).rows[0].id;
      await c.query(`UPDATE support_tickets SET status = 'open', resolved_at = NULL, last_message_at = now(), last_message_by = 'client' WHERE id = $1`, [id]);
      return { t, msgId };
    });
    await notifyStaff(db, config.APP_ORIGIN, t, t.status === "resolved" ? "Client reopened" : "Client replied",
      `${a.fullName} wrote:\n\n${b.body}`, `support:msg:${msgId}`, req.log);
    return reply.status(201).send({ id: msgId });
  });

  app.post("/tickets/:id/close", async (req) => {
    const a = requireTenantPermission(req, "support.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const t = (await c.query("UPDATE support_tickets SET status = 'closed', closed_at = now() WHERE id = $1 AND status <> 'closed' RETURNING id, ticket_no", [id])).rows[0];
      if (!t) {
        const exists = (await c.query("SELECT 1 FROM support_tickets WHERE id = $1", [id])).rowCount;
        if (!exists) throw notFound("Ticket not found");
        return { ok: true };
      }
      await audit(c, { tenantId: a.tenantId, ...meta(req, a), action: "support.ticket_closed", targetType: "support_ticket", targetId: id, metadata: { ticketNo: t.ticket_no } });
      return { ok: true };
    });
  });
}

// ======================================================================== platform
export async function supportPlatformRoutes(app: FastifyInstance) {
  const { db, config } = app.deps;
  app.addHook("preHandler", async (req) => { requireSuperAdmin(req); });

  app.get("/staff", async () =>
    db.tx(SYSTEM_CONTEXT, async (c) => ({
      staff: (await c.query("SELECT id, full_name, email FROM tenant_users WHERE role = 'super_admin' AND status = 'active' AND deleted_at IS NULL ORDER BY full_name")).rows,
    })));

  app.get("/tickets", async (req) => {
    const a = requireSuperAdmin(req);
    const q = listQuery.extend({
      tenantId: z.string().uuid().optional(),
      assigned: z.enum(["any", "me", "unassigned"]).default("any"),
      q: z.string().trim().max(100).optional(),
    }).parse(req.query);
    return db.tx(SYSTEM_CONTEXT, async (c) => {
      const search = q.q ? q.q.replace(/^#/, "") : null;
      const rows = (await c.query(`
        SELECT t.id, t.ticket_no, t.subject, t.category, t.priority, t.status, t.created_at, t.last_message_at, t.last_message_by,
               t.first_response_at, t.tenant_id, tn.name AS tenant_name, s.full_name AS assigned_to_name, t.assigned_to
        FROM support_tickets t JOIN tenants tn ON tn.id = t.tenant_id LEFT JOIN tenant_users s ON s.id = t.assigned_to
        WHERE ($1 = 'all' OR ($1 = 'active' AND t.status IN ('open', 'pending')) OR t.status = $1)
          AND ($2::uuid IS NULL OR t.tenant_id = $2)
          AND ($3 = 'any' OR ($3 = 'me' AND t.assigned_to = $4) OR ($3 = 'unassigned' AND t.assigned_to IS NULL))
          AND ($5::text IS NULL OR t.subject ILIKE '%' || $5 || '%' OR tn.name ILIKE '%' || $5 || '%' OR t.ticket_no::text = $5)
        ORDER BY (t.status = 'open' AND t.last_message_by = 'client') DESC,
                 CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
                 t.last_message_at DESC
        LIMIT 50 OFFSET $6`, [q.status, q.tenantId ?? null, q.assigned, a.userId, search?.replace(/[%_\\]/g, "\\$&") ?? null, (q.page - 1) * 50])).rows;
      const [counts] = (await c.query(`
        SELECT count(*) FILTER (WHERE status = 'open' AND last_message_by = 'client')::int AS awaiting_staff,
               count(*) FILTER (WHERE status IN ('open', 'pending'))::int AS active,
               count(*) FILTER (WHERE status IN ('open', 'pending') AND assigned_to IS NULL)::int AS unassigned,
               count(*) FILTER (WHERE status IN ('open', 'pending') AND priority = 'urgent')::int AS urgent
        FROM support_tickets`)).rows;
      return { tickets: rows, counts };
    });
  });

  app.get("/tickets/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    return db.tx(SYSTEM_CONTEXT, async (c) => {
      const ticket = (await c.query(`
        SELECT t.*, tn.name AS tenant_name, tn.status AS tenant_status, u.full_name AS created_by_name, u.email AS created_by_email,
               s.full_name AS assigned_to_name, cs.plan_name, cs.effective_status AS subscription_status
        FROM support_tickets t JOIN tenants tn ON tn.id = t.tenant_id
        LEFT JOIN tenant_users u ON u.id = t.created_by LEFT JOIN tenant_users s ON s.id = t.assigned_to
        LEFT JOIN current_subscriptions cs ON cs.tenant_id = t.tenant_id
        WHERE t.id = $1`, [id])).rows[0];
      if (!ticket) throw notFound("Ticket not found");
      const messages = (await c.query(`
        SELECT m.id, m.body, m.created_at, m.author_kind, m.is_internal, coalesce(u.full_name, 'Former user') AS author_name
        FROM support_ticket_messages m LEFT JOIN tenant_users u ON u.id = m.author_user_id
        WHERE m.ticket_id = $1 ORDER BY m.created_at, m.id`, [id])).rows;
      return { ticket, messages };
    });
  });

  app.post("/tickets/:id/messages", async (req, reply) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const b = z.object({ body, internal: z.boolean().default(false), status: z.enum(["open", "pending", "resolved"]).optional() }).parse(req.body);
    if (b.internal && b.status) throw badRequest("An internal note does not change the status. Change it separately.");
    const out = await db.tx(SYSTEM_CONTEXT, async (c) => {
      const t = (await c.query("SELECT id, tenant_id, ticket_no, subject, status, created_by FROM support_tickets WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!t) throw notFound("Ticket not found");
      if (t.status === "closed" && !b.internal) throw conflict("This ticket is closed. The client can open a new one.");
      const msgId = (await c.query(
        `INSERT INTO support_ticket_messages (tenant_id, ticket_id, author_user_id, body, is_internal, author_kind)
         VALUES ($1, $2, $3, $4, $5, 'staff') RETURNING id`, [t.tenant_id, id, a.userId, b.body, b.internal])).rows[0].id;
      if (!b.internal) {
        const status = b.status ?? "pending";
        await c.query(`
          UPDATE support_tickets SET status = $2, last_message_at = now(), last_message_by = 'staff',
                 first_response_at = coalesce(first_response_at, now()),
                 resolved_at = CASE WHEN $2 = 'resolved' THEN now() ELSE NULL END
          WHERE id = $1`, [id, status]);
        const to = await clientRecipients(c, t.tenant_id, t.created_by);
        await queueMail(c, clientMail(config.APP_ORIGIN, t, to,
          status === "resolved" ? "Resolved:" : "Reply on",
          `Lensmon AI support replied to your ticket:\n\n${clip(b.body)}${status === "resolved" ? "\n\nWe have marked this ticket as resolved. Reply if you still need help." : ""}`,
          `support:msg:${msgId}`));
      }
      await audit(c, { tenantId: t.tenant_id, ...meta(req, a), action: b.internal ? "support.internal_note" : "support.staff_reply",
        targetType: "support_ticket", targetId: id, metadata: { ticketNo: t.ticket_no, status: b.status ?? null } });
      return { id: msgId };
    });
    return reply.status(201).send(out);
  });

  app.patch("/tickets/:id", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const b = z.object({
      status: z.enum(STATUSES).optional(),
      priority: z.enum(PRIORITIES).optional(),
      assignedTo: z.string().uuid().nullable().optional(),
    }).refine((v) => v.status || v.priority || v.assignedTo !== undefined, "Nothing to change").parse(req.body);
    return db.tx(SYSTEM_CONTEXT, async (c) => {
      const t = (await c.query("SELECT * FROM support_tickets WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!t) throw notFound("Ticket not found");
      if (b.assignedTo) {
        const ok = (await c.query("SELECT 1 FROM tenant_users WHERE id = $1 AND role = 'super_admin' AND status = 'active' AND deleted_at IS NULL", [b.assignedTo])).rowCount;
        if (!ok) throw badRequest("Tickets can only be assigned to an active Super Admin.");
      }
      const status = b.status ?? t.status;
      const updated = (await c.query(`
        UPDATE support_tickets SET status = $2, priority = $3, assigned_to = $4,
               resolved_at = CASE WHEN $2 = 'resolved' THEN coalesce(resolved_at, now()) WHEN $2 = 'closed' THEN resolved_at ELSE NULL END,
               closed_at = CASE WHEN $2 = 'closed' THEN coalesce(closed_at, now()) ELSE NULL END
        WHERE id = $1 RETURNING id, ticket_no, status, priority, assigned_to`,
        [id, status, b.priority ?? t.priority, b.assignedTo === undefined ? t.assigned_to : b.assignedTo])).rows[0];
      if (b.status === "resolved" && t.status !== "resolved") {
        const to = await clientRecipients(c, t.tenant_id, t.created_by);
        await queueMail(c, clientMail(config.APP_ORIGIN, t, to, "Resolved:",
          "Lensmon AI support has marked your ticket as resolved. Reply on the ticket if you still need help.", `support:resolved:${id}:${Date.now()}`));
      }
      await audit(c, { tenantId: t.tenant_id, ...meta(req, a), action: "support.ticket_updated", targetType: "support_ticket", targetId: id,
        metadata: { ticketNo: t.ticket_no, from: { status: t.status, priority: t.priority, assignedTo: t.assigned_to }, to: b } });
      return { ticket: updated };
    });
  });
}
