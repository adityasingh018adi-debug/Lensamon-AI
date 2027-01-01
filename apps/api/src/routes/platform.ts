/**
 * Super Admin (platform owner) API. Every route requires role super_admin; queries run with
 * the platform RLS context. Client-side checks are never trusted.
 */
import { parsePatch } from "../lib/patch.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireFreshCode } from "../auth/step-up.js";
import { requireSuperAdmin, dbContext, type Auth } from "../auth/context.js";
import { audit } from "../lib/audit.js";
import { sendSecurityEmail } from "../lib/security-email.js";
import { resetUserMfa } from "./mfa.js";
import { handOver } from "./tenant.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { MODULE_MODEL_TASKS, MODULE_TYPES } from "../ai/modules.js";
import { assignSubscription, subscriptionInput } from "../lib/subscriptions.js";
import { inviteLink, issueUserToken } from "../lib/users.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal("")).transform((v) => v || null);

const tenantFields = {
  name: z.string().trim().min(2).max(160),
  legalName: optionalText(200),
  gstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{13}$/, "GSTIN must be 15 characters").optional().or(z.literal("")).transform((v) => v || null),
  contactName: optionalText(120),
  contactEmail: z.string().trim().toLowerCase().email().max(254).optional().or(z.literal("")).transform((v) => v || null),
  contactPhone: optionalText(30),
  addressLine: optionalText(300),
  city: optionalText(80),
  state: optionalText(80),
  pincode: optionalText(12),
  notes: optionalText(2000),
};

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "client";

/** Settings where 0 or a huge value would silently delete data or break grouping. */
const SETTING_RANGES: Record<string, [number, number]> = {
  "alerts.grouping_window_minutes": [1, 1440],
  "ai.event_retention_days": [1, 3650],
  "evidence.default_snapshot_retention_days": [1, 3650],
  "billing.grace_period_days": [0, 60],
  "billing.checkout_expiry_hours": [1, 168],
  "billing.renewal_reminder_days": [1, 60],
  "security.require_2fa_super_admin": [0, 1],
  "security.session_absolute_hours": [1, 168],
  "security.session_idle_minutes": [5, 1440],
  "security.max_failed_logins": [3, 20],
  "security.lockout_minutes": [5, 1440],
  "privacy.notification_retention_days": [30, 3650],
  "privacy.login_attempt_retention_days": [30, 3650],
  "privacy.deleted_user_anonymise_days": [1, 365],
  "audit.retention_days": [365, 3650],
};

export default async function platformRoutes(app: FastifyInstance) {
  const { db, settings, mailer, config } = app.deps;

  app.addHook("preHandler", async (req) => {
    requireSuperAdmin(req);
  });

  const meta = (req: FastifyRequest, a: Auth) => ({
    actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
  });

  /** Sends an invitation and returns the link only when email is not actually delivered (dev / unconfigured). */
  async function deliverInvite(to: string, name: string, company: string, token: string) {
    const link = inviteLink(config.APP_ORIGIN, token);
    await mailer.send({
      to,
      subject: `You're invited to ${company} on Lensmon AI`,
      text: `Hello ${name},\n\nAn account has been created for you on Lensmon AI for ${company}.\nSet your password within 7 days using this link:\n${link}\n\nLensmon AI — See More. Know More. Monitor Smarter.`,
    });
    return mailer.delivers ? null : link;
  }

  // ------------------------------------------------------------------ overview
  app.get("/overview", async (req) => {
    const a = requireSuperAdmin(req);
    return db.tx(dbContext(a), async (c) => {
      const q = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows;
      const [clients] = await q(`
        SELECT count(*) FILTER (WHERE deleted_at IS NULL)::int AS total,
               count(*) FILTER (WHERE deleted_at IS NULL AND status = 'suspended')::int AS suspended,
               count(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS deleted
        FROM tenants`);
      const [subs] = await q(`
        SELECT count(*) FILTER (WHERE cs.effective_status = 'active')::int AS active,
               count(*) FILTER (WHERE cs.effective_status = 'trialing')::int AS trial,
               count(*) FILTER (WHERE cs.effective_status IN ('expired', 'cancelled'))::int AS expired,
               count(*) FILTER (WHERE cs.effective_status = 'past_due')::int AS past_due,
               coalesce(sum(cs.monthly_value_paise) FILTER (WHERE cs.effective_status = 'active'), 0)::bigint AS mrr_paise
        FROM current_subscriptions cs JOIN tenants t ON t.id = cs.tenant_id AND t.deleted_at IS NULL`);
      const [cams] = await q(`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE c.status = 'online')::int AS online,
               count(*) FILTER (WHERE c.status IN ('offline', 'auth_failed', 'error'))::int AS offline,
               count(*) FILTER (WHERE c.status = 'unstable')::int AS unstable,
               count(*) FILTER (WHERE c.status = 'not_configured')::int AS not_configured,
               count(*) FILTER (WHERE c.ai_enabled)::int AS ai_enabled
        FROM cameras c JOIN tenants t ON t.id = c.tenant_id AND t.deleted_at IS NULL
        WHERE c.deleted_at IS NULL`);
      const [events] = await q(`
        SELECT count(*) FILTER (WHERE frame_ts > now() - interval '24 hours')::int AS last_24h,
               count(*) FILTER (WHERE frame_ts > now() - interval '30 days')::int AS last_30d
        FROM ai_events`);
      const [payments] = await q(`
        SELECT coalesce(sum(amount_paise - refunded_paise) FILTER (WHERE status IN ('captured', 'partially_refunded') AND captured_at > now() - interval '30 days'), 0)::bigint AS collected_30d_paise,
               count(*) FILTER (WHERE status IN ('created', 'authorized'))::int AS pending,
               count(*) FILTER (WHERE status = 'failed' AND created_at > now() - interval '30 days')::int AS failed_30d
        FROM payments`);
      const [usage] = await q(`
        SELECT coalesce((SELECT sum(bytes) FROM recordings_metadata WHERE deleted_at IS NULL), 0)::bigint AS storage_bytes,
               coalesce((SELECT sum(quantity) FROM usage_records WHERE metric = 'ai_frames' AND day > current_date - 30), 0)::bigint AS ai_frames_30d`);
      const expiring = await q(`
        SELECT t.id, t.name, cs.plan_name, cs.effective_status, cs.current_period_end
        FROM current_subscriptions cs JOIN tenants t ON t.id = cs.tenant_id AND t.deleted_at IS NULL
        WHERE cs.status IN ('trialing', 'active', 'past_due') AND cs.current_period_end < now() + interval '14 days'
        ORDER BY cs.current_period_end LIMIT 10`);
      const topUsage = await q(`
        SELECT t.id, t.name, count(c.id)::int AS cameras, cs.total_camera_limit AS camera_limit
        FROM tenants t
        LEFT JOIN cameras c ON c.tenant_id = t.id AND c.deleted_at IS NULL
        LEFT JOIN current_subscriptions cs ON cs.tenant_id = t.id
        WHERE t.deleted_at IS NULL
        GROUP BY t.id, cs.total_camera_limit ORDER BY count(c.id) DESC, t.name LIMIT 5`);
      const activity = await q(`
        SELECT l.action, l.created_at, l.target_type, t.name AS tenant_name, u.full_name AS actor_name
        FROM audit_logs l LEFT JOIN tenants t ON t.id = l.tenant_id LEFT JOIN tenant_users u ON u.id = l.actor_user_id
        ORDER BY l.created_at DESC LIMIT 10`);
      const [demo] = await q(`SELECT count(*) FILTER (WHERE status = 'new')::int AS new FROM demo_requests`);
      const mrr = Number(subs.mrr_paise);
      return {
        clients, subscriptions: { ...subs, mrr_paise: mrr, arr_paise: mrr * 12 },
        cameras: cams, aiEvents: events,
        payments: { ...payments, collected_30d_paise: Number(payments.collected_30d_paise) },
        usage: { storage_bytes: Number(usage.storage_bytes), ai_frames_30d: Number(usage.ai_frames_30d) },
        expiring, topUsage, activity, demoRequests: demo,
      };
    });
  });

  // ------------------------------------------------------------------ tenants
  app.get("/tenants", async (req) => {
    const a = requireSuperAdmin(req);
    const qs = z.object({
      search: z.string().trim().max(100).optional(),
      status: z.enum(["all", "active", "suspended", "deleted", "trialing", "expired"]).default("all"),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(25),
    }).parse(req.query);
    return db.tx(dbContext(a), async (c) => {
      const where: string[] = [];
      const params: unknown[] = [];
      if (qs.status === "deleted") where.push("t.deleted_at IS NOT NULL");
      else where.push("t.deleted_at IS NULL");
      if (qs.status === "active" || qs.status === "suspended") { params.push(qs.status); where.push(`t.status = $${params.length}`); }
      if (qs.status === "trialing" || qs.status === "expired") { params.push(qs.status); where.push(`cs.effective_status = $${params.length}`); }
      if (qs.search) {
        params.push(`%${qs.search.replace(/[%_\\]/g, "\\$&")}%`);
        where.push(`(t.name ILIKE $${params.length} OR t.contact_email ILIKE $${params.length} OR t.slug ILIKE $${params.length})`);
      }
      const whereSql = where.join(" AND ");
      const total = (await c.query(`SELECT count(*)::int AS n FROM tenants t LEFT JOIN current_subscriptions cs ON cs.tenant_id = t.id WHERE ${whereSql}`, params)).rows[0].n;
      params.push(qs.pageSize, (qs.page - 1) * qs.pageSize);
      const rows = (await c.query(`
        SELECT t.id, t.name, t.slug, t.status, t.contact_name, t.contact_email, t.city, t.created_at, t.deleted_at, t.purge_after,
               cs.plan_name, cs.plan_code, cs.effective_status AS subscription_status, cs.current_period_end,
               cs.total_camera_limit AS camera_limit,
               (SELECT count(*)::int FROM cameras c WHERE c.tenant_id = t.id AND c.deleted_at IS NULL) AS camera_count,
               (SELECT count(*)::int FROM cameras c WHERE c.tenant_id = t.id AND c.deleted_at IS NULL AND c.status = 'online') AS cameras_online
        FROM tenants t LEFT JOIN current_subscriptions cs ON cs.tenant_id = t.id
        WHERE ${whereSql}
        ORDER BY t.created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`, params)).rows;
      return { total, page: qs.page, pageSize: qs.pageSize, tenants: rows };
    });
  });

  app.post("/tenants", async (req, reply) => {
    const a = requireSuperAdmin(req);
    const body = z.object({
      ...tenantFields,
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,62}$/).optional(),
      admin: z.object({ fullName: z.string().trim().min(1).max(120), email: z.string().trim().toLowerCase().email().max(254) }),
      subscription: subscriptionInput,
    }).parse(req.body);
    const owner = await db.tx(dbContext(a), (c) => c.query("SELECT 1 FROM platform_owner WHERE user_id = $1", [a.userId]));
    if (!owner.rowCount) throw forbidden("Only the platform owner can create clients.", "owner_only");
    await requireFreshCode(app.deps, req, a, "create_client");
    const s = await settings.get();

    const result = await db.tx(dbContext(a), async (c) => {
      let slug = body.slug ?? slugify(body.name);
      if (!body.slug) {
        const taken = await c.query("SELECT 1 FROM tenants WHERE slug = $1", [slug]);
        if (taken.rowCount) slug = `${slug.slice(0, 44)}-${Math.random().toString(36).slice(2, 7)}`;
      }
      const t = (await c.query(
        `INSERT INTO tenants (name, legal_name, slug, gstin, contact_name, contact_email, contact_phone, address_line, city, state, pincode, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id, name, slug`,
        [body.name, body.legalName, slug, body.gstin, body.contactName, body.contactEmail ?? body.admin.email,
         body.contactPhone, body.addressLine, body.city, body.state, body.pincode, body.notes])).rows[0];
      const exists = await c.query("SELECT 1 FROM tenant_users WHERE email = $1 AND deleted_at IS NULL", [body.admin.email]);
      if (exists.rowCount) throw conflict("A user with this admin email already exists.", "email_taken");
      const u = (await c.query(
        `INSERT INTO tenant_users (tenant_id, role, email, full_name, status, is_owner) VALUES ($1, 'client_admin', $2, $3, 'invited', true) RETURNING id`,
        [t.id, body.admin.email, body.admin.fullName])).rows[0];
      const sub = await assignSubscription(c, t.id, body.subscription, a.userId, s["billing.default_trial_days"], s["billing.grace_period_days"]);
      const token = await issueUserToken(c, { id: u.id, tenantId: t.id }, "invite");
      await audit(c, { ...meta(req, a), tenantId: t.id, action: "platform.tenant_created", targetType: "tenant", targetId: t.id,
        metadata: { plan: body.subscription.planCode, mode: body.subscription.mode } });
      return { tenant: t, adminUserId: u.id, subscriptionId: sub.id, token };
    });
    void sendSecurityEmail(mailer, a.email, a.fullName, "new client created",
      `The client "${body.name}" was created from your account.\n\nIf this was not you, reset your password now and sign out your other devices.`);
    const link = await deliverInvite(body.admin.email, body.admin.fullName, body.name, result.token);
    reply.status(201);
    return {
      tenant: result.tenant, adminUserId: result.adminUserId, subscriptionId: result.subscriptionId,
      invitation: { emailed: mailer.delivers, link },
    };
  });

  app.get("/tenants/:id", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const tenant = (await c.query("SELECT * FROM tenants WHERE id = $1", [id])).rows[0];
      if (!tenant) throw notFound("Client not found");
      const subscription = (await c.query("SELECT * FROM current_subscriptions WHERE tenant_id = $1", [id])).rows[0] ?? null;
      const history = (await c.query(
        `SELECT s.id, p.name AS plan_name, s.status, s.billing_cycle, s.price_paise, s.current_period_start, s.current_period_end, s.created_at
         FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 20`, [id])).rows;
      const users = (await c.query(
        `SELECT id, email, full_name, role, status, last_login_at, created_at, totp_enabled, is_owner, position FROM tenant_users
         WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY created_at`, [id])).rows;
      const [usage] = (await c.query(`
        SELECT (SELECT count(*)::int FROM branches WHERE tenant_id = $1) AS branches,
               (SELECT count(*)::int FROM cameras WHERE tenant_id = $1 AND deleted_at IS NULL) AS cameras,
               (SELECT count(*)::int FROM cameras WHERE tenant_id = $1 AND deleted_at IS NULL AND status = 'online') AS cameras_online,
               (SELECT count(*)::int FROM cameras WHERE tenant_id = $1 AND deleted_at IS NULL AND ai_enabled) AS cameras_ai,
               (SELECT count(*)::int FROM ai_events WHERE tenant_id = $1 AND frame_ts > now() - interval '30 days') AS ai_events_30d,
               (SELECT coalesce(sum(bytes), 0)::bigint FROM recordings_metadata WHERE tenant_id = $1 AND deleted_at IS NULL) AS storage_bytes`, [id])).rows;
      const payments = (await c.query(
        `SELECT id, provider, amount_paise, currency, status, method, captured_at, created_at FROM payments
         WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 20`, [id])).rows;
      return { tenant, subscription, history, users, usage: { ...usage, storage_bytes: Number(usage.storage_bytes) }, payments };
    });
  });

  app.post("/tenants/:id/users/:userId/2fa/reset", async (req) => {
    const a = requireSuperAdmin(req);
    const { id, userId } = z.object({ id: uuid, userId: uuid }).parse(req.params);
    await requireFreshCode(app.deps, req, a, "reset_two_factor");
    const u = await db.tx(dbContext(a), async (c) => {
      const t = (await c.query("SELECT 1 FROM tenant_users WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL", [userId, id])).rowCount;
      if (!t) throw notFound("User not found");
      const u = (await resetUserMfa(c, userId))!;
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.user_2fa_reset", targetType: "user", targetId: userId });
      return u;
    });
    await sendSecurityEmail(mailer, u.email, u.full_name, "two-factor sign-in reset",
      "Lensmon AI support reset two-factor sign-in on your account, and you were signed out everywhere. Set it up again the next time you sign in.\n\nIf you did not ask for this, contact your administrator.");
    return { ok: true };
  });

  app.patch("/tenants/:id", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const body = parsePatch(z.object(tenantFields), req.body);
    const cols: Record<string, string> = {
      name: "name", legalName: "legal_name", gstin: "gstin", contactName: "contact_name", contactEmail: "contact_email",
      contactPhone: "contact_phone", addressLine: "address_line", city: "city", state: "state", pincode: "pincode", notes: "notes",
    };
    const sets: string[] = [];
    const params: unknown[] = [id];
    for (const [k, v] of Object.entries(body)) {
      if (v === undefined || !cols[k]) continue;
      params.push(v);
      sets.push(`${cols[k]} = $${params.length}`);
    }
    if (!sets.length) throw badRequest("Nothing to update");
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(`UPDATE tenants SET ${sets.join(", ")} WHERE id = $1 AND deleted_at IS NULL RETURNING id, name`, params);
      if (!r.rowCount) throw notFound("Client not found");
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.tenant_updated", targetType: "tenant", targetId: id, metadata: { fields: Object.keys(body) } });
      return r.rows[0];
    });
  });

  app.post("/tenants/:id/suspend", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(`UPDATE tenants SET status = 'suspended', suspended_reason = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [id, reason]);
      if (!r.rowCount) throw notFound("Client not found");
      // End every active session of the client immediately.
      const s = await c.query("UPDATE user_sessions SET revoked_at = now() WHERE tenant_id = $1 AND revoked_at IS NULL", [id]);
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.tenant_suspended", targetType: "tenant", targetId: id, metadata: { reason, sessionsRevoked: s.rowCount } });
      return { ok: true };
    });
  });

  app.post("/tenants/:id/activate", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(`UPDATE tenants SET status = 'active', suspended_reason = NULL WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [id]);
      if (!r.rowCount) throw notFound("Client not found");
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.tenant_activated", targetType: "tenant", targetId: id });
      return { ok: true };
    });
  });

  /** Soft delete with safeguards: the slug must be typed to confirm; data is kept for the restore window. */
  app.post("/tenants/:id/delete", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const { confirmSlug } = z.object({ confirmSlug: z.string() }).parse(req.body);
    await requireFreshCode(app.deps, req, a, "delete_client");
    const s = await settings.get();
    return db.tx(dbContext(a), async (c) => {
      const t = (await c.query("SELECT slug FROM tenants WHERE id = $1 AND deleted_at IS NULL", [id])).rows[0];
      if (!t) throw notFound("Client not found");
      if (t.slug !== confirmSlug) throw badRequest("Confirmation does not match the client's ID (slug).", "confirmation_mismatch");
      const r = await c.query(
        `UPDATE tenants SET deleted_at = now(), status = 'suspended', suspended_reason = 'deleted',
           purge_after = now() + make_interval(days => $2) WHERE id = $1 RETURNING purge_after`, [id, s["data.tenant_restore_window_days"]]);
      await c.query("UPDATE user_sessions SET revoked_at = now() WHERE tenant_id = $1 AND revoked_at IS NULL", [id]);
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.tenant_deleted", targetType: "tenant", targetId: id });
      return { ok: true, purgeAfter: r.rows[0].purge_after };
    });
  });

  app.post("/tenants/:id/restore", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(
        `UPDATE tenants SET deleted_at = NULL, purge_after = NULL, status = 'suspended', suspended_reason = 'restored — review before activating'
         WHERE id = $1 AND deleted_at IS NOT NULL AND (purge_after IS NULL OR purge_after > now()) RETURNING id`, [id]);
      if (!r.rowCount) throw badRequest("This client cannot be restored (not deleted, or the restore window has passed).", "not_restorable");
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.tenant_restored", targetType: "tenant", targetId: id });
      return { ok: true, status: "suspended" };
    });
  });

  /** For a company whose owner has left: support checks who is asking, then names another active Client Admin. */
  app.post("/tenants/:id/users/:userId/make-owner", async (req) => {
    const a = requireSuperAdmin(req);
    const { id, userId } = z.object({ id: uuid, userId: uuid }).parse(req.params);
    await requireFreshCode(app.deps, req, a, "change_owner");
    await db.tx(dbContext(a), async (c) => {
      await handOver(c, id, userId);
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.owner_changed", targetType: "user", targetId: userId });
    });
    return { ok: true };
  });

  /** Re-send an invitation to an invited user, or invite an additional Client Admin. */
  app.post("/tenants/:id/invitations", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const body = z.union([
      z.object({ userId: uuid }),
      z.object({ fullName: z.string().trim().min(1).max(120), email: z.string().trim().toLowerCase().email().max(254) }),
    ]).parse(req.body);
    await requireFreshCode(app.deps, req, a, "invite_admin");
    const out = await db.tx(dbContext(a), async (c) => {
      const t = (await c.query("SELECT id, name FROM tenants WHERE id = $1 AND deleted_at IS NULL", [id])).rows[0];
      if (!t) throw notFound("Client not found");
      let user: { id: string; email: string; full_name: string };
      if ("userId" in body) {
        user = (await c.query("SELECT id, email, full_name, status FROM tenant_users WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL", [body.userId, id])).rows[0];
        if (!user) throw notFound("User not found");
        if ((user as unknown as { status: string }).status !== "invited") throw badRequest("This user has already accepted their invitation. Use password reset instead.", "already_active");
      } else {
        user = (await c.query(
          `INSERT INTO tenant_users (tenant_id, role, email, full_name, status) VALUES ($1, 'client_admin', $2, $3, 'invited') RETURNING id, email, full_name`,
          [id, body.email, body.fullName])).rows[0];
      }
      const token = await issueUserToken(c, { id: user.id, tenantId: id }, "invite");
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.invitation_sent", targetType: "user", targetId: user.id });
      return { user, token, company: t.name };
    });
    const link = await deliverInvite(out.user.email, out.user.full_name, out.company, out.token);
    return { userId: out.user.id, invitation: { emailed: mailer.delivers, link } };
  });

  // ------------------------------------------------------------------ subscriptions
  app.put("/tenants/:id/subscription", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const body = subscriptionInput.parse(req.body);
    const s = await settings.get();
    return db.tx(dbContext(a), async (c) => {
      const t = await c.query("SELECT 1 FROM tenants WHERE id = $1 AND deleted_at IS NULL", [id]);
      if (!t.rowCount) throw notFound("Client not found");
      const sub = await assignSubscription(c, id, body, a.userId, s["billing.default_trial_days"], s["billing.grace_period_days"]);
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.subscription_assigned", targetType: "subscription", targetId: sub.id, metadata: body });
      return sub;
    });
  });

  app.patch("/tenants/:id/subscription", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const body = z.object({
      extendDays: z.number().int().min(1).max(3650).optional(),
      periodEnd: z.coerce.date().optional(),
      cameraLimit: z.number().int().min(0).max(10000).optional(),
      extraCameras: z.number().int().min(0).max(10000).optional(),
      status: z.enum(["active", "suspended", "cancelled"]).optional(),
      notes: z.string().max(1000).optional(),
    }).refine((b) => Object.values(b).some((v) => v !== undefined), "Nothing to update").parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const sub = (await c.query(
        `SELECT id, current_period_end, status FROM subscriptions WHERE tenant_id = $1 AND status IN ('trialing','active','past_due','suspended')`, [id])).rows[0];
      if (!sub) throw notFound("This client has no live subscription. Assign one first.");
      let end: Date = new Date(sub.current_period_end);
      if (body.periodEnd) end = body.periodEnd;
      if (body.extendDays) end = new Date(Math.max(end.getTime(), Date.now()) + body.extendDays * 86_400_000);
      const r = await c.query(
        `UPDATE subscriptions SET current_period_end = $2,
           camera_limit = coalesce($3, camera_limit), extra_cameras = coalesce($4, extra_cameras),
           status = coalesce($5, status), notes = coalesce($6, notes),
           cancelled_at = CASE WHEN $5 = 'cancelled' THEN now() ELSE cancelled_at END,
           trial_ends_at = CASE WHEN status = 'trialing' THEN $2 ELSE trial_ends_at END,
           grace_period_ends_at = CASE WHEN status = 'trialing' OR $7::int <= 0 THEN NULL ELSE $2::timestamptz + make_interval(days => $7::int) END
         WHERE id = $1 RETURNING id, status, current_period_end, camera_limit, extra_cameras`,
        [sub.id, end, body.cameraLimit ?? null, body.extraCameras ?? null, body.status ?? null, body.notes ?? null, (await settings.get())["billing.grace_period_days"]]);
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.subscription_updated", targetType: "subscription", targetId: sub.id, metadata: body });
      return r.rows[0];
    });
  });

  // ------------------------------------------------------------------ plans
  const planBody = z.object({
    name: z.string().trim().min(2).max(60),
    description: z.string().trim().max(300).nullable().optional(),
    cameraLimit: z.number().int().min(1).max(10000).nullable(),
    priceMonthlyPaise: z.number().int().min(0).nullable(),
    priceQuarterlyPaise: z.number().int().min(0).nullable(),
    priceYearlyPaise: z.number().int().min(0).nullable(),
    extraCameraMonthlyPaise: z.number().int().min(0).nullable().optional(),
    features: z.array(z.string().max(60)).max(40).default([]),
    trialDays: z.number().int().min(0).max(90).default(14),
    isCustom: z.boolean().default(false),
    isPublic: z.boolean().default(true),
    isActive: z.boolean().default(true),
    sortOrder: z.number().int().min(0).max(1000).default(0),
  });

  app.get("/plans", async (req) => {
    const a = requireSuperAdmin(req);
    return db.tx(dbContext(a), async (c) => ({
      plans: (await c.query(`
        SELECT p.*, (SELECT count(*)::int FROM current_subscriptions cs WHERE cs.plan_id = p.id AND cs.effective_status IN ('active','trialing','past_due')) AS live_subscriptions
        FROM subscription_plans p ORDER BY sort_order, name`)).rows,
    }));
  });

  app.post("/plans", async (req, reply) => {
    const a = requireSuperAdmin(req);
    const body = planBody.extend({ code: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{2,40}$/) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(
        `INSERT INTO subscription_plans (code, name, description, camera_limit, price_monthly_paise, price_quarterly_paise, price_yearly_paise,
           extra_camera_monthly_paise, features, trial_days, is_custom, is_public, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [body.code, body.name, body.description ?? null, body.cameraLimit, body.priceMonthlyPaise, body.priceQuarterlyPaise, body.priceYearlyPaise,
         body.extraCameraMonthlyPaise ?? null, JSON.stringify(body.features), body.trialDays, body.isCustom, body.isPublic, body.isActive, body.sortOrder]);
      await audit(c, { ...meta(req, a), tenantId: null, action: "platform.plan_created", targetType: "plan", targetId: r.rows[0].id, metadata: body });
      reply.status(201);
      return r.rows[0];
    });
  });

  app.patch("/plans/:id", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const body = parsePatch(planBody, req.body);
    const cols: Record<string, string> = {
      name: "name", description: "description", cameraLimit: "camera_limit", priceMonthlyPaise: "price_monthly_paise",
      priceQuarterlyPaise: "price_quarterly_paise", priceYearlyPaise: "price_yearly_paise", extraCameraMonthlyPaise: "extra_camera_monthly_paise",
      features: "features", trialDays: "trial_days", isCustom: "is_custom", isPublic: "is_public", isActive: "is_active", sortOrder: "sort_order",
    };
    const sets: string[] = [];
    const params: unknown[] = [id];
    for (const [k, v] of Object.entries(body)) {
      if (v === undefined || !cols[k]) continue;
      params.push(k === "features" ? JSON.stringify(v) : v);
      sets.push(`${cols[k]} = $${params.length}`);
    }
    if (!sets.length) throw badRequest("Nothing to update");
    return db.tx(dbContext(a), async (c) => {
      // Existing subscriptions keep their agreed price; plan edits apply to new assignments.
      const r = await c.query(`UPDATE subscription_plans SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, params);
      if (!r.rowCount) throw notFound("Plan not found");
      await audit(c, { ...meta(req, a), tenantId: null, action: "platform.plan_updated", targetType: "plan", targetId: id, metadata: body });
      return r.rows[0];
    });
  });

  // ------------------------------------------------------------------ add-on AI modules
  // A module goes live for customers only through this route, and only with an active, licensed model of
  // the right kind plus the evaluation report that justified the release (the table's CHECK enforces it too).
  app.get("/ai-modules", async (req) => {
    const a = requireSuperAdmin(req);
    return db.tx(dbContext(a), async (c) => ({
      modules: (await c.query(`
        SELECT m.code, m.name, m.status, m.evaluation_report, m.released_at, m.updated_at,
               md.id AS model_id, md.name AS model_name, md.version AS model_version, md.licence AS model_licence,
               (SELECT count(*)::int FROM ai_rules r WHERE r.detection_type = m.code AND r.deleted_at IS NULL) AS rules
        FROM ai_modules m LEFT JOIN ai_models md ON md.id = m.model_id ORDER BY m.code`)).rows,
      candidateModels: (await c.query(
        "SELECT id, name, version, task, licence FROM ai_models WHERE is_active AND task IN ('classification', 'action_recognition') ORDER BY created_at DESC")).rows,
    }));
  });

  app.patch("/ai-modules/:code", async (req) => {
    const a = requireSuperAdmin(req);
    const { code } = z.object({ code: z.enum(MODULE_TYPES) }).parse(req.params);
    const b = z.discriminatedUnion("status", [
      z.object({ status: z.literal("released"), modelId: z.string().uuid(), evaluationReport: z.string().trim().min(3).max(500) }),
      z.object({ status: z.literal("planned") }),
    ]).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      if (b.status === "released") {
        const m = (await c.query("SELECT task, licence, is_active FROM ai_models WHERE id = $1", [b.modelId])).rows[0];
        if (!m || !m.is_active) throw badRequest("Choose an active, registered model", "bad_model");
        if (!MODULE_MODEL_TASKS[code].includes(m.task)) throw badRequest(`This module needs a ${MODULE_MODEL_TASKS[code].join(" or ")} model`, "bad_model");
      }
      const r = await c.query(b.status === "released"
        ? `UPDATE ai_modules SET status = 'released', model_id = $2, evaluation_report = $3, released_at = now(), released_by = $4 WHERE code = $1 RETURNING code, status, released_at`
        : `UPDATE ai_modules SET status = 'planned', released_at = NULL, released_by = NULL WHERE code = $1 RETURNING code, status, released_at`,
        b.status === "released" ? [code, b.modelId, b.evaluationReport, a.userId] : [code]);
      if (!r.rowCount) throw notFound("Module not found");
      await audit(c, { ...meta(req, a), tenantId: null, action: b.status === "released" ? "platform.ai_module_released" : "platform.ai_module_withdrawn",
        targetType: "ai_module", metadata: { code, ...(b.status === "released" ? { modelId: b.modelId, evaluationReport: b.evaluationReport } : {}) } });
      return { module: r.rows[0] };
    });
  });

  // ------------------------------------------------------------------ settings
  app.get("/settings", async (req) => {
    const a = requireSuperAdmin(req);
    return db.tx(dbContext(a), async (c) => ({
      settings: (await c.query("SELECT key, value, description, updated_at FROM system_settings ORDER BY key")).rows,
    }));
  });

  app.put("/settings/:key", async (req) => {
    const a = requireSuperAdmin(req);
    const { key } = z.object({ key: z.string().regex(/^[a-z0-9_.]{2,80}$/) }).parse(req.params);
    const { value } = z.object({ value: z.number().int().min(0).max(100000) }).parse(req.body);
    const range = SETTING_RANGES[key];
    if (range && (value < range[0] || value > range[1])) throw badRequest(`This setting must be between ${range[0]} and ${range[1]}`, "out_of_range");
    if (key.startsWith("security.") || key.startsWith("audit.")) await requireFreshCode(app.deps, req, a, "security_setting");
    const out = await db.tx(dbContext(a), async (c) => {
      const r = await c.query("UPDATE system_settings SET value = to_jsonb($2::int), updated_by = $3, updated_at = now() WHERE key = $1 RETURNING key, value", [key, value, a.userId]);
      if (!r.rowCount) throw notFound("Unknown setting");
      await audit(c, { ...meta(req, a), tenantId: null, action: "platform.setting_updated", targetType: "setting", targetId: key, metadata: { value } });
      return r.rows[0];
    });
    settings.invalidate();
    return out;
  });

  // ------------------------------------------------------------------ audit + demo requests + payments
  app.get("/audit-logs", async (req) => {
    const a = requireSuperAdmin(req);
    const qs = z.object({
      tenantId: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).default(50),
      kind: z.enum(["all", "sign_in", "clients", "billing"]).default("all"),
      q: z.string().trim().max(100).optional(), before: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    }).parse(req.query);
    const like = qs.q ? `%${qs.q.replace(/[\\%_]/g, "\\$&")}%` : null;
    return db.tx(dbContext(a), async (c) => {
      const logs = (await c.query(`
        SELECT l.id, l.action, l.target_type, l.target_id, host(l.ip) AS ip, l.created_at, l.metadata,
               t.name AS tenant_name, u.full_name AS actor_name, l.actor_role
        FROM audit_logs l LEFT JOIN tenants t ON t.id = l.tenant_id LEFT JOIN tenant_users u ON u.id = l.actor_user_id
        WHERE ($1::uuid IS NULL OR l.tenant_id = $1) AND ($3::bigint IS NULL OR l.id < $3)
          AND ($4::text IS NULL OR l.action ILIKE $4 OR u.full_name ILIKE $4 OR t.name ILIKE $4 OR host(l.ip) ILIKE $4)
          AND ($5 = 'all' OR ($5 = 'sign_in' AND l.action LIKE 'auth.%')
            OR ($5 = 'clients' AND (l.action LIKE 'platform.tenant%' OR l.action IN ('platform.owner_changed', 'platform.invitation_sent', 'platform.user_2fa_reset')))
            OR ($5 = 'billing' AND (l.action LIKE 'billing.%' OR l.action ~ '^platform\\.(subscription|manual_payment|refund|plan|coupon)')))
        ORDER BY l.id DESC LIMIT $2`, [qs.tenantId ?? null, qs.limit, qs.before ?? null, like, qs.kind])).rows;
      return { logs, more: logs.length === qs.limit };
    });
  });

  /** Who tried to sign in, who holds the keys, and what is weak. Never returns passwords, codes or tokens. */
  app.get("/security", async (req) => {
    const a = requireSuperAdmin(req);
    const { show } = z.object({ show: z.enum(["failed", "all"]).default("failed") }).parse(req.query);
    // "mfa_pending" is a correct password that still waits for its code: neither a success nor a failure.
    const FAILED = "NOT success AND reason <> 'mfa_pending'";
    return db.tx(dbContext(a), async (c) => ({
      counts: (await c.query(`
        SELECT count(*) FILTER (WHERE ${FAILED} AND created_at > now() - interval '24 hours')::int AS failed_24h,
               count(*) FILTER (WHERE ${FAILED})::int AS failed_7d, count(*) FILTER (WHERE success)::int AS ok_7d,
               count(DISTINCT ip) FILTER (WHERE ${FAILED})::int AS failed_ips_7d
        FROM login_attempts WHERE created_at > now() - interval '7 days'`)).rows[0],
      locked: (await c.query("SELECT count(*)::int AS n FROM tenant_users WHERE locked_until > now() AND deleted_at IS NULL")).rows[0].n,
      admins: (await c.query(`
        SELECT u.id, u.full_name, u.email, u.status, u.totp_enabled, u.last_login_at, (o.user_id IS NOT NULL) AS is_owner
        FROM tenant_users u LEFT JOIN platform_owner o ON o.user_id = u.id
        WHERE u.role = 'super_admin' AND u.deleted_at IS NULL ORDER BY is_owner DESC, u.status, u.created_at`)).rows,
      clientAdmins: (await c.query(`
        SELECT count(*)::int AS total, count(*) FILTER (WHERE totp_enabled)::int AS with_2fa FROM tenant_users u
        WHERE role = 'client_admin' AND status = 'active' AND deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = u.tenant_id AND t.deleted_at IS NULL)`)).rows[0],
      attempts: (await c.query(`
        SELECT id, email, host(ip) AS ip, success, reason, created_at FROM login_attempts
        WHERE reason <> 'mfa_pending' AND ($1 = 'all' OR NOT success) ORDER BY created_at DESC LIMIT 100`, [show])).rows,
      mail: mailer.delivers,
    }));
  });

  app.get("/demo-requests", async (req) => {
    const a = requireSuperAdmin(req);
    return db.tx(dbContext(a), async (c) => ({
      requests: (await c.query("SELECT id, full_name, company, email, phone, camera_count, message, status, created_at FROM demo_requests ORDER BY created_at DESC LIMIT 200")).rows,
    }));
  });

  app.patch("/demo-requests/:id", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const { status } = z.object({ status: z.enum(["new", "contacted", "converted", "closed"]) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query("UPDATE demo_requests SET status = $2 WHERE id = $1 RETURNING id, status", [id, status]);
      if (!r.rowCount) throw notFound();
      return r.rows[0];
    });
  });

  app.get("/payments", async (req) => {
    const a = requireSuperAdmin(req);
    return db.tx(dbContext(a), async (c) => ({
      payments: (await c.query(`
        SELECT p.id, p.tenant_id, t.name AS tenant_name, p.provider, p.provider_payment_id, p.amount_paise, p.refunded_paise, p.currency, p.status,
               p.method, p.reference, p.failure_reason, p.invoice_id, p.captured_at, p.created_at
        FROM payments p JOIN tenants t ON t.id = p.tenant_id ORDER BY p.created_at DESC LIMIT 300`)).rows,
    }));
  });
}
