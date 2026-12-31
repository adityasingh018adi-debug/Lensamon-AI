/**
 * Client (tenant) API, for Client Admins and Viewers. The tenant comes only from the
 * server-side session (never from the URL or body), and RLS scopes every query to it.
 */
import { parsePatch } from "../lib/patch.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { dbContext, requireAuth, requireTenantPermission, VIEWER_GRANTABLE, type Auth } from "../auth/context.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { inviteLink, issueUserToken } from "../lib/users.js";
import { sendSecurityEmail } from "../lib/security-email.js";
import { resetUserMfa } from "./mfa.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal("")).transform((v) => v || null);

export default async function tenantRoutes(app: FastifyInstance) {
  const { db, mailer, config } = app.deps;

  app.addHook("preHandler", async (req) => {
    const a = requireAuth(req);
    if (!a.tenantId) throw forbidden("This area is only available inside a client account");
  });

  const meta = (req: FastifyRequest, a: Auth) => ({
    tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
  });

  /** SQL predicate restricting cameras for viewers to the cameras explicitly granted to them. */
  const cameraScope = (a: Auth, alias = "c") =>
    a.role === "client_viewer" ? `AND ${alias}.id IN (SELECT camera_id FROM user_camera_grants WHERE user_id = '${a.userId}'::uuid)` : "";
  // a.userId comes from the server-side session (a uuid from our DB), never from input.

  // ------------------------------------------------------------------ dashboard
  app.get("/overview", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    const { branchId } = z.object({ branchId: z.uuid().optional() }).parse(req.query);
    return db.tx(dbContext(a), async (c) => {
      // branchId is a checked uuid, and RLS still limits it to this company's cameras.
      const scope = `${cameraScope(a)} ${branchId ? `AND c.id IN (SELECT id FROM cameras WHERE branch_id = '${branchId}'::uuid)` : ""}`;
      const [cams] = (await c.query(`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE status = 'online')::int AS online,
               count(*) FILTER (WHERE status IN ('offline','auth_failed','error'))::int AS offline,
               count(*) FILTER (WHERE status = 'unstable')::int AS unstable,
               count(*) FILTER (WHERE status = 'not_configured')::int AS not_configured,
               count(*) FILTER (WHERE ai_enabled)::int AS ai_enabled,
               count(*) FILTER (WHERE ai_enabled AND ai_status = 'active' AND ai_last_seen_at > now() - interval '5 minutes')::int AS ai_active,
               count(*) FILTER (WHERE ai_enabled AND ai_status = 'error')::int AS ai_error
        FROM cameras c WHERE deleted_at IS NULL ${scope}`)).rows;
      const [alerts] = (await c.query(`
        SELECT count(*) FILTER (WHERE first_seen_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')::int AS today,
               count(*) FILTER (WHERE first_seen_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') - interval '1 day') AT TIME ZONE 'Asia/Kolkata'
                                  AND first_seen_at < now() - interval '1 day')::int AS yesterday_by_now,
               count(*) FILTER (WHERE priority = 'critical' AND status IN ('open','notified','acknowledged','under_review'))::int AS critical_open,
               count(*) FILTER (WHERE status IN ('open','notified'))::int AS pending
        FROM alerts al WHERE true ${scope.replaceAll("c.id", "al.camera_id")}`)).rows;
      const [events] = (await c.query(`
        SELECT count(*) FILTER (WHERE frame_ts >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')::int AS today
        FROM ai_events e WHERE true ${scope.replaceAll("c.id", "e.camera_id")}`)).rows;
      const daily = (await c.query(`
        SELECT to_char(d, 'YYYY-MM-DD') AS day, count(e.id)::int AS events
        FROM generate_series((now() AT TIME ZONE 'Asia/Kolkata')::date - 13, (now() AT TIME ZONE 'Asia/Kolkata')::date, interval '1 day') d
        LEFT JOIN ai_events e ON (e.frame_ts AT TIME ZONE 'Asia/Kolkata')::date = d::date ${scope.replaceAll("c.id", "e.camera_id")}
        GROUP BY d ORDER BY d`)).rows;
      const categories = (await c.query(`
        SELECT detection_type, count(*)::int AS events FROM ai_events e
        WHERE frame_ts > now() - interval '30 days' ${scope.replaceAll("c.id", "e.camera_id")}
        GROUP BY detection_type ORDER BY events DESC`)).rows;
      const branchHealth = (await c.query(`
        SELECT b.id, b.name,
               count(c.id)::int AS cameras,
               count(c.id) FILTER (WHERE c.status = 'online')::int AS online,
               count(c.id) FILTER (WHERE c.status IN ('offline','auth_failed','error'))::int AS offline,
               count(c.id) FILTER (WHERE c.status = 'unstable')::int AS unstable,
               (SELECT count(*)::int FROM alerts al WHERE al.branch_id = b.id AND al.status IN ('open','notified','acknowledged','under_review') ${scope.replaceAll("c.id", "al.camera_id")}) AS open_alerts
        FROM branches b LEFT JOIN cameras c ON c.branch_id = b.id AND c.deleted_at IS NULL ${scope}
        ${branchId ? `WHERE b.id = '${branchId}'::uuid` : ""}
        GROUP BY b.id ORDER BY b.name`)).rows;
      const uptime = (await c.query(`
        SELECT to_char(date_trunc('day', h.checked_at), 'YYYY-MM-DD') AS day,
               round(100.0 * count(*) FILTER (WHERE h.status = 'online') / nullif(count(*), 0), 1)::float AS uptime_pct,
               count(*)::int AS checks
        FROM camera_health h WHERE h.checked_at > now() - interval '7 days' ${scope.replaceAll("c.id", "h.camera_id")}
        GROUP BY 1 ORDER BY 1`)).rows;
      const network = (await c.query(`
        SELECT c.id, c.name, b.name AS branch, c.status, c.ai_enabled, c.ai_status
        FROM cameras c JOIN branches b ON b.id = c.branch_id WHERE c.deleted_at IS NULL ${scope} ORDER BY b.name, c.name LIMIT 48`)).rows;
      const locations = (await c.query(`
        SELECT b.id, b.name FROM branches b ${a.role === "client_viewer" ? `WHERE EXISTS (SELECT 1 FROM cameras c WHERE c.branch_id = b.id AND c.deleted_at IS NULL ${cameraScope(a)})` : ""} ORDER BY b.name`)).rows;
      let subscription = null;
      if (a.permissions.has("billing.manage")) {
        subscription = (await c.query(`
          SELECT plan_name, plan_code, effective_status AS status, billing_cycle, total_camera_limit AS camera_limit,
                 current_period_end, trial_ends_at FROM current_subscriptions WHERE tenant_id = $1`, [a.tenantId])).rows[0] ?? null;
      }
      const [usage] = (await c.query(`
        SELECT coalesce(sum(quantity) FILTER (WHERE metric = 'ai_frames'), 0)::bigint AS ai_frames_30d
        FROM usage_records WHERE day > current_date - 30`)).rows;
      return {
        cameras: cams, alerts: { ...alerts, ...{ ai_events_today: events.today } }, subscription,
        usage: { ai_frames_30d: Number(usage.ai_frames_30d) },
        charts: { daily, categories, branchHealth, uptime }, network, locations,
      };
    });
  });

  // ------------------------------------------------------------------ company profile
  app.get("/profile", async (req) => {
    const a = requireAuth(req);
    return db.tx(dbContext(a), async (c) => {
      const t = (await c.query(
        `SELECT id, name, legal_name, slug, gstin, contact_name, contact_email, contact_phone, address_line, city, state, pincode, country, status, require_2fa, created_at
         FROM tenants WHERE id = $1`, [a.tenantId])).rows[0];
      if (!t) throw notFound();
      return t;
    });
  });

  app.patch("/profile", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    const body = z.object({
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
    }).partial().parse(req.body);
    const cols: Record<string, string> = {
      name: "name", legalName: "legal_name", gstin: "gstin", contactName: "contact_name", contactEmail: "contact_email",
      contactPhone: "contact_phone", addressLine: "address_line", city: "city", state: "state", pincode: "pincode",
    };
    const sets: string[] = [];
    const params: unknown[] = [a.tenantId];
    for (const [k, v] of Object.entries(body)) {
      if (v === undefined || !cols[k]) continue;
      params.push(v);
      sets.push(`${cols[k]} = $${params.length}`);
    }
    if (!sets.length) throw badRequest("Nothing to update");
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(`UPDATE tenants SET ${sets.join(", ")} WHERE id = $1 RETURNING id, name`, params);
      await audit(c, { ...meta(req, a), action: "tenant.profile_updated", targetType: "tenant", targetId: a.tenantId, metadata: { fields: Object.keys(body) } });
      return r.rows[0];
    });
  });

  // ------------------------------------------------------------------ security policy
  app.put("/security", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    const body = z.object({ require2fa: z.boolean() }).parse(req.body);
    if (body.require2fa && !a.totpEnabled) {
      throw badRequest("Turn on two-factor sign-in for your own account first (Account → Security).", "mfa_not_enabled");
    }
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query("UPDATE tenants SET require_2fa = $2 WHERE id = $1 RETURNING require_2fa", [a.tenantId, body.require2fa]);
      const without = (await c.query("SELECT count(*)::int AS n FROM tenant_users WHERE deleted_at IS NULL AND status = 'active' AND NOT totp_enabled")).rows[0].n;
      await audit(c, { ...meta(req, a), action: "tenant.security_policy_updated", targetType: "tenant", targetId: a.tenantId, metadata: body });
      return { require2fa: r.rows[0].require_2fa, usersWithout2fa: without };
    });
  });

  // ------------------------------------------------------------------ alert escalation
  app.get("/alert-escalation", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    return db.tx(dbContext(a), async (c) => (await c.query('SELECT escalate_critical_min AS "criticalMin", escalate_high_min AS "highMin" FROM tenants WHERE id = $1', [a.tenantId])).rows[0]);
  });

  app.put("/alert-escalation", async (req) => {
    const a = requireTenantPermission(req, "company.manage");
    const minutes = z.number().int().min(5).max(1440).nullable();
    const b = z.object({ criticalMin: minutes, highMin: minutes }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await c.query("UPDATE tenants SET escalate_critical_min = $2, escalate_high_min = $3, escalate_since = now() WHERE id = $1", [a.tenantId, b.criticalMin, b.highMin]);
      await audit(c, { ...meta(req, a), action: "tenant.alert_escalation_updated", targetType: "tenant", targetId: a.tenantId, metadata: b });
      return b;
    });
  });

  // ------------------------------------------------------------------ branches
  const branchBody = z.object({
    name: z.string().trim().min(1).max(120),
    code: optionalText(30),
    addressLine: optionalText(300),
    city: optionalText(80),
    state: optionalText(80),
    pincode: optionalText(12),
    timezone: z.string().trim().max(60).default("Asia/Kolkata"),
    contactName: optionalText(120),
    contactPhone: optionalText(30),
    isActive: z.boolean().default(true),
  });
  const branchCols: Record<string, string> = {
    name: "name", code: "code", addressLine: "address_line", city: "city", state: "state", pincode: "pincode",
    timezone: "timezone", contactName: "contact_name", contactPhone: "contact_phone", isActive: "is_active",
  };

  app.get("/branches", async (req) => {
    const a = requireAuth(req);
    return db.tx(dbContext(a), async (c) => ({
      branches: (await c.query(`
        SELECT b.*, (SELECT count(*)::int FROM cameras c WHERE c.branch_id = b.id AND c.deleted_at IS NULL ${cameraScope(a)}) AS camera_count
        FROM branches b ORDER BY b.name`)).rows,
    }));
  });

  app.post("/branches", async (req, reply) => {
    const a = requireTenantPermission(req, "branches.manage");
    const b = branchBody.parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(
        `INSERT INTO branches (tenant_id, name, code, address_line, city, state, pincode, timezone, contact_name, contact_phone, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [a.tenantId, b.name, b.code, b.addressLine, b.city, b.state, b.pincode, b.timezone, b.contactName, b.contactPhone, b.isActive]);
      await audit(c, { ...meta(req, a), action: "tenant.branch_created", targetType: "branch", targetId: r.rows[0].id });
      reply.status(201);
      return r.rows[0];
    });
  });

  app.patch("/branches/:id", async (req) => {
    const a = requireTenantPermission(req, "branches.manage");
    const { id } = idParam.parse(req.params);
    const body = parsePatch(branchBody, req.body);
    const sets: string[] = [];
    const params: unknown[] = [id];
    for (const [k, v] of Object.entries(body)) {
      if (v === undefined || !branchCols[k]) continue;
      params.push(v);
      sets.push(`${branchCols[k]} = $${params.length}`);
    }
    if (!sets.length) throw badRequest("Nothing to update");
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(`UPDATE branches SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, params);
      if (!r.rowCount) throw notFound("Branch not found");
      await audit(c, { ...meta(req, a), action: "tenant.branch_updated", targetType: "branch", targetId: id });
      return r.rows[0];
    });
  });

  app.delete("/branches/:id", async (req) => {
    const a = requireTenantPermission(req, "branches.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const used = (await c.query("SELECT count(*)::int AS n FROM cameras WHERE branch_id = $1", [id])).rows[0].n;
      if (used > 0) throw conflict("Move or remove this branch's cameras before deleting it.", "branch_in_use");
      const r = await c.query("DELETE FROM branches WHERE id = $1 RETURNING id", [id]);
      if (!r.rowCount) throw notFound("Branch not found");
      await audit(c, { ...meta(req, a), action: "tenant.branch_deleted", targetType: "branch", targetId: id });
      return { ok: true };
    });
  });

  // ------------------------------------------------------------------ users
  const role = z.enum(["client_admin", "client_viewer"]);
  const extraPermissions = z.array(z.enum(VIEWER_GRANTABLE as unknown as [string, ...string[]])).max(10);

  app.get("/users", async (req) => {
    const a = requireTenantPermission(req, "users.manage");
    return db.tx(dbContext(a), async (c) => ({
      users: (await c.query(
        `SELECT id, email, full_name, phone, role, status, extra_permissions, last_login_at, created_at, totp_enabled
         FROM tenant_users WHERE deleted_at IS NULL ORDER BY created_at`)).rows,
      grantablePermissions: VIEWER_GRANTABLE,
    }));
  });

  app.post("/users", async (req, reply) => {
    const a = requireTenantPermission(req, "users.manage");
    const body = z.object({
      fullName: z.string().trim().min(1).max(120),
      email: z.string().trim().toLowerCase().email().max(254),
      phone: optionalText(30),
      role,
      extraPermissions: extraPermissions.default([]),
    }).parse(req.body);
    const out = await db.tx(dbContext(a), async (c) => {
      const company = (await c.query("SELECT name FROM tenants WHERE id = $1", [a.tenantId])).rows[0].name;
      const u = (await c.query(
        `INSERT INTO tenant_users (tenant_id, role, email, full_name, phone, status, extra_permissions)
         VALUES ($1, $2, $3, $4, $5, 'invited', $6) RETURNING id, email, full_name, role, status`,
        [a.tenantId, body.role, body.email, body.fullName, body.phone,
         JSON.stringify(body.role === "client_viewer" ? body.extraPermissions : [])])).rows[0];
      const token = await issueUserToken(c, { id: u.id, tenantId: a.tenantId }, "invite");
      await audit(c, { ...meta(req, a), action: "tenant.user_invited", targetType: "user", targetId: u.id, metadata: { role: body.role } });
      return { user: u, token, company };
    });
    const link = inviteLink(config.APP_ORIGIN, out.token);
    await mailer.send({
      to: out.user.email,
      subject: `You're invited to ${out.company} on Lensmon AI`,
      text: `Hello ${out.user.full_name},\n\n${a.fullName} has invited you to ${out.company} on Lensmon AI.\nSet your password within 7 days:\n${link}\n\nLensmon AI`,
    });
    reply.status(201);
    return { user: out.user, invitation: { emailed: mailer.delivers, link: mailer.delivers ? null : link } };
  });

  app.patch("/users/:id", async (req) => {
    const a = requireTenantPermission(req, "users.manage");
    const { id } = idParam.parse(req.params);
    const body = z.object({
      fullName: z.string().trim().min(1).max(120).optional(),
      phone: optionalText(30),
      role: role.optional(),
      status: z.enum(["active", "disabled"]).optional(),
      extraPermissions: extraPermissions.optional(),
    }).parse(req.body);
    if (id === a.userId && (body.role || body.status)) throw badRequest("You cannot change your own role or status.", "self_change");
    return db.tx(dbContext(a), async (c) => {
      const u = (await c.query("SELECT id, role, status FROM tenant_users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE", [id])).rows[0];
      if (!u) throw notFound("User not found");
      if (body.status === "active" && u.status === "invited") throw badRequest("This user must accept their invitation first.", "invite_pending");
      const newRole = body.role ?? u.role;
      await assertAdminRemains(c, id, newRole, body.status ?? u.status);
      const r = await c.query(
        `UPDATE tenant_users SET full_name = coalesce($2, full_name), phone = coalesce($3, phone), role = $4,
           status = coalesce($5, status), extra_permissions = $6
         WHERE id = $1 RETURNING id, email, full_name, role, status, extra_permissions`,
        [id, body.fullName ?? null, body.phone ?? null, newRole, body.status ?? null,
         JSON.stringify(newRole === "client_viewer" ? body.extraPermissions ?? [] : [])]);
      if (body.status === "disabled" || body.role) {
        await c.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [id]);
      }
      await audit(c, { ...meta(req, a), action: "tenant.user_updated", targetType: "user", targetId: id, metadata: body });
      return r.rows[0];
    });
  });

  app.delete("/users/:id", async (req) => {
    const a = requireTenantPermission(req, "users.manage");
    const { id } = idParam.parse(req.params);
    if (id === a.userId) throw badRequest("You cannot remove your own account.", "self_change");
    return db.tx(dbContext(a), async (c) => {
      const u = (await c.query("SELECT id FROM tenant_users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE", [id])).rows[0];
      if (!u) throw notFound("User not found");
      await assertAdminRemains(c, id, "client_viewer", "disabled");
      await c.query("UPDATE tenant_users SET deleted_at = now(), status = 'disabled' WHERE id = $1", [id]);
      await c.query("UPDATE alerts SET assigned_to = NULL, assigned_at = NULL WHERE assigned_to = $1 AND status NOT IN ('resolved', 'dismissed')", [id]);
      await c.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [id]);
      await audit(c, { ...meta(req, a), action: "tenant.user_removed", targetType: "user", targetId: id });
      return { ok: true };
    });
  });

  app.post("/users/:id/2fa/reset", async (req) => {
    const a = requireTenantPermission(req, "users.manage");
    const { id } = idParam.parse(req.params);
    if (id === a.userId) throw badRequest("Use Account → Security to change your own two-factor sign-in.", "self_change");
    const u = await db.tx(dbContext(a), async (c) => {
      const u = await resetUserMfa(c, id); // RLS: only users of this company are visible
      if (!u) throw notFound("User not found");
      await audit(c, { ...meta(req, a), action: "tenant.user_2fa_reset", targetType: "user", targetId: id });
      return u;
    });
    await sendSecurityEmail(mailer, u.email, u.full_name, "two-factor sign-in reset",
      `${a.fullName} reset two-factor sign-in on your Lensmon AI account, and you were signed out everywhere. Set it up again the next time you sign in.\n\nIf you did not ask for this, contact your administrator.`);
    return { ok: true };
  });

  app.post("/users/:id/resend-invite", async (req) => {
    const a = requireTenantPermission(req, "users.manage");
    const { id } = idParam.parse(req.params);
    const out = await db.tx(dbContext(a), async (c) => {
      const u = (await c.query("SELECT id, email, full_name, status FROM tenant_users WHERE id = $1 AND deleted_at IS NULL", [id])).rows[0];
      if (!u) throw notFound("User not found");
      if (u.status !== "invited") throw badRequest("This user has already accepted their invitation.", "already_active");
      const token = await issueUserToken(c, { id, tenantId: a.tenantId }, "invite");
      await audit(c, { ...meta(req, a), action: "tenant.user_invite_resent", targetType: "user", targetId: id });
      return { u, token };
    });
    const link = inviteLink(config.APP_ORIGIN, out.token);
    await mailer.send({ to: out.u.email, subject: "Your Lensmon AI invitation", text: `Hello ${out.u.full_name},\n\nSet your password within 7 days:\n${link}\n\nLensmon AI` });
    return { invitation: { emailed: mailer.delivers, link: mailer.delivers ? null : link } };
  });

  // ------------------------------------------------------------------ subscription (read-only for clients until Phase 5 billing)
  app.get("/subscription", async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    return db.tx(dbContext(a), async (c) => {
      const current = (await c.query(
        `SELECT cs.plan_name, cs.plan_code, cs.effective_status AS status, cs.billing_cycle, cs.camera_limit, cs.extra_cameras,
                cs.total_camera_limit, cs.price_paise, cs.currency, cs.trial_ends_at, cs.current_period_start, cs.current_period_end,
                cs.cancel_at_period_end, p.features
         FROM current_subscriptions cs JOIN subscription_plans p ON p.id = cs.plan_id WHERE cs.tenant_id = $1`, [a.tenantId])).rows[0] ?? null;
      const cameraCount = (await c.query("SELECT count(*)::int AS n FROM cameras WHERE deleted_at IS NULL")).rows[0].n;
      const invoices = (await c.query(
        "SELECT id, invoice_number, status, total_paise, currency, issued_at, paid_at FROM invoices ORDER BY created_at DESC LIMIT 24")).rows;
      const payments = (await c.query(
        "SELECT id, amount_paise, currency, status, method, captured_at, created_at FROM payments ORDER BY created_at DESC LIMIT 24")).rows;
      return { current, cameraCount, invoices, payments, onlinePaymentsAvailable: !!app.deps.razorpay };
    });
  });

  app.get("/audit-logs", async (req) => {
    const a = requireTenantPermission(req, "audit.view");
    return db.tx(dbContext(a), async (c) => ({
      logs: (await c.query(`
        SELECT l.id, l.action, l.target_type, l.ip, l.created_at, u.full_name AS actor_name, l.actor_role
        FROM audit_logs l LEFT JOIN tenant_users u ON u.id = l.actor_user_id
        ORDER BY l.created_at DESC LIMIT 100`)).rows,
    }));
  });
}

/** Ensures the tenant keeps at least one active Client Admin after a change to `userId`. */
async function assertAdminRemains(c: import("pg").PoolClient, userId: string, newRole: string, newStatus: string) {
  if (newRole === "client_admin" && newStatus === "active") return;
  const others = (await c.query(
    `SELECT count(*)::int AS n FROM tenant_users
     WHERE role = 'client_admin' AND status = 'active' AND deleted_at IS NULL AND id <> $1`, [userId])).rows[0].n;
  if (others === 0) throw badRequest("Your company must keep at least one active Client Admin.", "last_admin");
}
