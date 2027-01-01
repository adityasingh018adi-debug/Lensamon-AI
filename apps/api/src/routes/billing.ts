/**
 * Billing API.
 *  - /api/tenant/billing/*    Client Admins (billing.manage): plans, quote, Razorpay checkout, invoices.
 *  - /api/platform/billing/*  Super Admin: seller profile, coupons, orders, invoices, refunds, manual payments.
 *  - /api/webhooks/razorpay   Razorpay webhooks (signature-checked against the raw body; no session).
 *
 * Nothing here is activated from what the browser says: the Checkout callback is signature-checked
 * and then the payment is re-read from Razorpay; webhooks are HMAC-verified and de-duplicated.
 */
import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { dbContext, requireSuperAdmin, requireTenantPermission, type Auth } from "../auth/context.js";
import { requireFreshCode } from "../auth/step-up.js";
import { SYSTEM_CONTEXT } from "../db.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, HttpError, notFound } from "../lib/errors.js";
import { RazorpayError, verifyPaymentSignature, verifyWebhookSignature, type RzpPayment } from "../billing/razorpay.js";
import { createOrder, fulfilOrder, getProfile, profileProblems, quote, scheduleChange, type OrderRow, type Target } from "../billing/service.js";
import { recordFailedPayment, settlePayment, type SettleDeps } from "../billing/settle.js";
import { GST_STATES } from "../billing/gst.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const targetSchema = z.object({
  planCode: z.string().trim().min(2).max(40),
  billingCycle: z.enum(["monthly", "quarterly", "yearly"]),
  extraCameras: z.coerce.number().int().min(0).max(1000).default(0),
});
const couponCode = z.string().trim().max(40).optional().or(z.literal("")).transform((v) => v || null);

type Meta = { tenantId: string | null; actorUserId: string; actorRole: string; ip: string; userAgent: string | null };
const meta = (req: FastifyRequest, a: Auth): Meta => ({
  tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
});

function providerError(err: unknown): HttpError {
  const msg = err instanceof RazorpayError ? err.message : "Could not reach the payment provider.";
  return new HttpError(502, "payment_provider_error", `Payment provider error: ${msg} Please try again.`);
}

/** Why online payment is or is not available — shown to clients and the Super Admin as-is. */
async function onlineStatus(app: FastifyInstance) {
  const { razorpay, config, db } = app.deps;
  const profile = await db.tx(SYSTEM_CONTEXT, (c) => getProfile(c));
  const problems = profileProblems(profile);
  let reason: string | null = null;
  if (!razorpay) reason = "Online payment is not set up yet. Lensmon AI has not connected a payment account.";
  else if (problems.length) reason = "Online payment is not set up yet. Lensmon AI has not completed its invoice details.";
  return {
    available: reason === null, reason, keyId: razorpay?.keyId ?? null,
    mode: config.RAZORPAY_KEY_ID?.startsWith("rzp_live_") ? "live" as const : config.RAZORPAY_KEY_ID ? "test" as const : null,
    profileProblems: problems,
  };
}

function settleDeps(app: FastifyInstance): SettleDeps {
  return { db: app.deps.db, razorpay: app.deps.razorpay!, graceDays: async () => (await app.deps.settings.get())["billing.grace_period_days"] };
}

const ORDER_COLS = `o.id, o.kind, o.status, o.billing_cycle, o.camera_limit, o.extra_cameras, o.total_paise, o.subtotal_paise, o.credit_paise,
  o.discount_paise, o.currency, o.provider, o.failure_reason, o.created_at, o.paid_at, o.expires_at, p.name AS plan_name, p.code AS plan_code`;

// =====================================================================================================
// Client routes
// =====================================================================================================
export async function billingTenantRoutes(app: FastifyInstance) {
  const { db, settings } = app.deps;

  app.addHook("preHandler", async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    if (!a.tenantId) throw new HttpError(403, "forbidden", "This area is only available inside a client account");
  });

  app.get("/", async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    const online = await onlineStatus(app);
    const s = await settings.get();
    return db.tx(dbContext(a), async (c) => {
      const current = (await c.query(
        `SELECT cs.id, cs.plan_id, cs.plan_name, cs.plan_code, cs.status AS stored_status, cs.effective_status AS status, cs.billing_cycle,
                cs.camera_limit, cs.extra_cameras, cs.total_camera_limit, cs.price_paise, cs.currency, cs.trial_ends_at,
                cs.current_period_start, cs.current_period_end, cs.grace_period_ends_at, cs.cancel_at_period_end, cs.scheduled_change, p.features
         FROM current_subscriptions cs JOIN subscription_plans p ON p.id = cs.plan_id WHERE cs.tenant_id = $1`, [a.tenantId])).rows[0] ?? null;
      const plans = (await c.query(
        `SELECT id, code, name, description, camera_limit, price_monthly_paise, price_quarterly_paise, price_yearly_paise,
                extra_camera_monthly_paise, features, is_custom
         FROM subscription_plans WHERE is_active AND (is_public OR id = $1) ORDER BY sort_order, name`, [current?.plan_id ?? null])).rows;
      const camerasInUse = (await c.query("SELECT count(*)::int AS n FROM cameras WHERE deleted_at IS NULL")).rows[0].n;
      const invoices = (await c.query(
        "SELECT id, invoice_number, status, total_paise, currency, period_start, period_end, issued_at, paid_at FROM invoices ORDER BY created_at DESC LIMIT 36")).rows;
      const payments = (await c.query(
        "SELECT id, provider, amount_paise, refunded_paise, currency, status, method, failure_reason, reference, captured_at, created_at FROM payments ORDER BY created_at DESC LIMIT 36")).rows;
      const orders = (await c.query(
        `SELECT ${ORDER_COLS} FROM billing_orders o JOIN subscription_plans p ON p.id = o.plan_id ORDER BY o.created_at DESC LIMIT 10`)).rows;
      const details = (await c.query("SELECT name, legal_name, gstin, address_line, city, state, pincode, contact_email FROM tenants WHERE id = $1", [a.tenantId])).rows[0];
      return {
        current, plans, camerasInUse, invoices, payments, orders, details,
        online: { available: online.available, reason: online.reason, mode: online.mode },
        gracePeriodDays: s["billing.grace_period_days"], states: GST_STATES,
      };
    });
  });

  app.get("/quote", async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    const q = targetSchema.extend({ coupon: couponCode }).parse(req.query);
    return db.tx(SYSTEM_CONTEXT, (c) => quote(c, a.tenantId!, q, q.coupon));
  });

  app.post("/checkout", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    const body = targetSchema.extend({
      couponCode,
      idempotencyKey: z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/),
    }).parse(req.body);
    const online = await onlineStatus(app);
    if (!online.available) throw conflict(online.reason!, "online_payment_unavailable");
    const s = await settings.get();
    const rzp = app.deps.razorpay!;

    const { order, quote: q } = await db.tx(SYSTEM_CONTEXT, async (c) => {
      const r = await createOrder(c, {
        tenantId: a.tenantId!, userId: a.userId, target: body, couponCode: body.couponCode,
        idempotencyKey: body.idempotencyKey, provider: "razorpay", expiryHours: s["billing.checkout_expiry_hours"],
      });
      if (!r.reused) await audit(c, { ...meta(req, a), action: "billing.checkout_started", targetType: "billing_order", targetId: r.order.id, metadata: { kind: r.quote.kind, totalPaise: r.quote.totalPaise } });
      return r;
    });
    if (order.status !== "created") throw conflict(`This checkout is already ${order.status}. Start a new checkout.`, "order_closed");

    let providerOrderId = order.provider_order_id;
    if (!providerOrderId) {
      let rz;
      try {
        rz = await rzp.createOrder({
          amount: Number(order.total_paise), currency: order.currency, receipt: order.id,
          notes: { billing_order_id: order.id, tenant_id: order.tenant_id, kind: order.kind },
        });
      } catch (err) {
        req.log.warn({ err, orderId: order.id }, "razorpay order creation failed");
        await db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE billing_orders SET status = 'failed', failure_reason = $2 WHERE id = $1 AND status = 'created'",
          [order.id, "Could not create the payment order"]));
        throw providerError(err);
      }
      if (rz.amount !== Number(order.total_paise) || rz.currency !== order.currency) throw providerError(new RazorpayError("amount mismatch", 502));
      providerOrderId = await db.tx(SYSTEM_CONTEXT, async (c) => {
        const u = await c.query("UPDATE billing_orders SET provider_order_id = $2 WHERE id = $1 AND provider_order_id IS NULL RETURNING provider_order_id", [order.id, rz.id]);
        return u.rows[0]?.provider_order_id ?? (await c.query("SELECT provider_order_id FROM billing_orders WHERE id = $1", [order.id])).rows[0].provider_order_id;
      });
    }
    const t = (await db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT name, contact_email, contact_phone FROM tenants WHERE id = $1", [a.tenantId]))).rows[0];
    return {
      orderId: order.id, quote: q,
      checkout: {
        key: rzp.keyId, order_id: providerOrderId, amount: Number(order.total_paise), currency: order.currency,
        name: "Lensmon AI", description: `${q.plan.name} plan (${q.billingCycle})`,
        prefill: { name: a.fullName, email: a.email, contact: t?.contact_phone ?? undefined },
        notes: { billing_order_id: order.id },
      },
    };
  });

  app.post("/orders/:id/verify", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    const { id } = idParam.parse(req.params);
    const body = z.object({
      razorpayOrderId: z.string().min(6).max(64),
      razorpayPaymentId: z.string().min(6).max(64),
      razorpaySignature: z.string().min(16).max(200),
    }).parse(req.body);
    const rzp = app.deps.razorpay;
    if (!rzp) throw conflict("Online payment is not set up.", "online_payment_unavailable");
    const order = (await db.tx(dbContext(a), (c) => c.query("SELECT * FROM billing_orders WHERE id = $1", [id]))).rows[0] as OrderRow | undefined;
    if (!order) throw notFound("Order not found");
    if (order.provider !== "razorpay" || order.provider_order_id !== body.razorpayOrderId
      || !verifyPaymentSignature(body.razorpayOrderId, body.razorpayPaymentId, body.razorpaySignature, app.deps.config.RAZORPAY_KEY_SECRET!)) {
      await db.tx(SYSTEM_CONTEXT, (c) => audit(c, { ...meta(req, a), action: "billing.signature_rejected", targetType: "billing_order", targetId: id }));
      throw badRequest("The payment confirmation could not be verified.", "invalid_signature");
    }
    let payment: RzpPayment;
    try { payment = await rzp.fetchPayment(body.razorpayPaymentId); } catch (err) { throw providerError(err); }
    try {
      const r = await settlePayment(settleDeps(app), order.id, payment);
      if (r.outcome === "paid") return { status: "paid", invoiceId: r.invoiceId, subscriptionId: r.subscriptionId };
      if (r.outcome === "failed") return { status: "failed", reason: r.reason };
      return { status: "pending", providerStatus: r.status };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err instanceof RazorpayError) throw providerError(err);
      throw err;
    }
  });

  app.get("/orders/:id", async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const o = (await c.query(`SELECT ${ORDER_COLS} FROM billing_orders o JOIN subscription_plans p ON p.id = o.plan_id WHERE o.id = $1`, [id])).rows[0];
      if (!o) throw notFound("Order not found");
      const inv = (await c.query("SELECT id FROM invoices WHERE billing_order_id = $1", [id])).rows[0];
      return { order: o, invoiceId: inv?.id ?? null };
    });
  });

  app.post("/scheduled-change", async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    const body = targetSchema.parse(req.body);
    return db.tx(SYSTEM_CONTEXT, async (c) => {
      const change = await scheduleChange(c, a.tenantId!, a.userId, body as Target);
      await audit(c, { ...meta(req, a), action: "billing.change_scheduled", targetType: "subscription", metadata: change });
      return { scheduledChange: change };
    });
  });

  app.delete("/scheduled-change", async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    return db.tx(SYSTEM_CONTEXT, async (c) => {
      const r = await c.query(
        `UPDATE subscriptions SET scheduled_change = NULL WHERE tenant_id = $1 AND status IN ('active', 'past_due') AND scheduled_change IS NOT NULL RETURNING id`, [a.tenantId]);
      if (!r.rowCount) throw notFound("No change is scheduled.");
      await audit(c, { ...meta(req, a), action: "billing.change_cancelled", targetType: "subscription", targetId: r.rows[0].id });
      return { ok: true };
    });
  });

  app.post("/cancel", async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    const { cancelAtPeriodEnd } = z.object({ cancelAtPeriodEnd: z.boolean() }).parse(req.body);
    return db.tx(SYSTEM_CONTEXT, async (c) => {
      const r = await c.query(
        `UPDATE subscriptions SET cancel_at_period_end = $2 WHERE tenant_id = $1 AND status IN ('active', 'past_due') RETURNING id, current_period_end`,
        [a.tenantId, cancelAtPeriodEnd]);
      if (!r.rowCount) throw badRequest("There is no paid subscription to cancel.", "no_paid_subscription");
      await audit(c, { ...meta(req, a), action: cancelAtPeriodEnd ? "billing.cancel_requested" : "billing.cancel_withdrawn", targetType: "subscription", targetId: r.rows[0].id });
      return { cancelAtPeriodEnd, endsAt: r.rows[0].current_period_end };
    });
  });

  const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal("")).transform((v) => v || null);
  app.patch("/details", async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    const body = z.object({
      legalName: optionalText(200),
      gstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{13}$/, "GSTIN must be 15 characters").optional().or(z.literal("")).transform((v) => v || null),
      addressLine: optionalText(300),
      city: optionalText(80),
      state: optionalText(80),
      pincode: optionalText(12),
    }).parse(req.body);
    if (body.gstin && !GST_STATES[body.gstin.slice(0, 2)]) throw badRequest("The GSTIN's first two digits are not a valid state code.", "invalid_gstin");
    return db.tx(dbContext(a), async (c) => {
      await c.query(
        "UPDATE tenants SET legal_name = $2, gstin = $3, address_line = $4, city = $5, state = $6, pincode = $7 WHERE id = $1",
        [a.tenantId, body.legalName, body.gstin, body.addressLine, body.city, body.state, body.pincode]);
      await audit(c, { ...meta(req, a), action: "billing.details_updated", targetType: "tenant", targetId: a.tenantId! });
      return { ok: true };
    });
  });

  app.get("/invoices/:id", async (req) => {
    const a = requireTenantPermission(req, "billing.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const inv = (await c.query("SELECT * FROM invoices WHERE id = $1", [id])).rows[0];
      if (!inv) throw notFound("Invoice not found");
      const payments = (await c.query("SELECT provider, method, reference, amount_paise, refunded_paise, status, captured_at, provider_payment_id FROM payments WHERE invoice_id = $1", [id])).rows;
      return { invoice: inv, payments };
    });
  });
}

// =====================================================================================================
// Razorpay webhooks
// =====================================================================================================
export async function razorpayWebhookRoutes(app: FastifyInstance) {
  const { db, config } = app.deps;
  // Keep the exact bytes: the signature is computed over the raw body.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));

  app.post("/razorpay", { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!app.deps.razorpay || !config.RAZORPAY_WEBHOOK_SECRET) {
      return reply.status(503).send({ error: { code: "not_configured", message: "Razorpay is not configured." } });
    }
    const raw = typeof req.body === "string" ? req.body : "";
    const sig = req.headers["x-razorpay-signature"];
    if (typeof sig !== "string" || !raw || !verifyWebhookSignature(raw, sig, config.RAZORPAY_WEBHOOK_SECRET)) {
      req.log.warn({ ip: req.ip }, "razorpay webhook with an invalid signature");
      return reply.status(400).send({ error: { code: "invalid_signature", message: "Invalid signature" } });
    }
    let payload: { event?: string; payload?: Record<string, { entity?: Record<string, unknown> }> };
    try { payload = JSON.parse(raw); } catch { return reply.status(400).send({ error: { code: "invalid_json", message: "Invalid JSON" } }); }
    const header = req.headers["x-razorpay-event-id"];
    const eventId = typeof header === "string" && header.length <= 100 ? header : `sha256:${createHash("sha256").update(raw).digest("hex")}`;
    const eventType = String(payload.event ?? "unknown").slice(0, 80);

    const row = (await db.tx(SYSTEM_CONTEXT, (c) => c.query(
      `INSERT INTO webhook_events (provider, event_id, event_type, signature_valid, payload) VALUES ('razorpay', $1, $2, true, $3)
       ON CONFLICT (provider, event_id) DO UPDATE SET event_type = EXCLUDED.event_type RETURNING id, processed_at`,
      [eventId, eventType, payload]))).rows[0];
    if (row.processed_at) return { ok: true, duplicate: true };

    try {
      const note = await handleEvent(app, eventType, payload);
      await db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE webhook_events SET processed_at = now(), processing_error = $2 WHERE id = $1", [row.id, note]));
      return { ok: true };
    } catch (err) {
      req.log.error({ err, eventId, eventType }, "razorpay webhook processing failed");
      await db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE webhook_events SET processing_error = $2 WHERE id = $1",
        [row.id, String((err as Error).message ?? err).slice(0, 500)]));
      return reply.status(500).send({ error: { code: "processing_failed", message: "Will be retried" } }); // Razorpay retries
    }
  });
}

/** Returns a note stored with the event (null = handled normally). */
async function handleEvent(app: FastifyInstance, type: string, payload: { payload?: Record<string, { entity?: Record<string, unknown> }> }): Promise<string | null> {
  const { db } = app.deps;
  const payment = payload.payload?.payment?.entity as RzpPayment | undefined;
  if (["payment.authorized", "payment.captured", "order.paid", "payment.failed"].includes(type)) {
    if (!payment?.order_id) return "No order on this payment; ignored.";
    const order = (await db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT * FROM billing_orders WHERE provider_order_id = $1", [payment.order_id]))).rows[0] as OrderRow | undefined;
    if (!order) return "Order not created by Lensmon AI; ignored.";
    if (type === "payment.failed") {
      await db.tx(SYSTEM_CONTEXT, (c) => recordFailedPayment(c, order, payment));
      return null;
    }
    // order.paid carries the captured payment; payment.authorized may need capturing.
    await settlePayment(settleDeps(app), order.id, type === "order.paid" ? { ...payment, status: payment.status ?? "captured" } : payment);
    return null;
  }
  if (type.startsWith("refund.")) {
    const refund = payload.payload?.refund?.entity as { payment_id?: string; amount?: number; status?: string } | undefined;
    if (!refund?.payment_id) return "No payment on this refund; ignored.";
    if (type !== "refund.processed") return null;
    // Use Razorpay's running total so a repeated event never counts a refund twice.
    const total = payment?.amount_refunded ?? (await app.deps.razorpay!.fetchPayment(refund.payment_id)).amount_refunded ?? null;
    await db.tx(SYSTEM_CONTEXT, (c) => applyRefund(c, refund.payment_id!, total, refund.amount ?? 0));
    return null;
  }
  return "Event type not used by Lensmon AI.";
}

async function applyRefund(c: import("pg").PoolClient, providerPaymentId: string, totalRefunded: number | null, thisRefund: number) {
  await c.query(
    `UPDATE payments SET refunded_paise = least(amount_paise, coalesce($2::bigint, refunded_paise + $3::bigint)),
       status = CASE WHEN least(amount_paise, coalesce($2::bigint, refunded_paise + $3::bigint)) >= amount_paise THEN 'refunded' ELSE 'partially_refunded' END
     WHERE provider = 'razorpay' AND provider_payment_id = $1 AND status IN ('captured', 'partially_refunded', 'refunded')`,
    [providerPaymentId, totalRefunded, thisRefund]);
}

// =====================================================================================================
// Super Admin routes
// =====================================================================================================
export async function billingPlatformRoutes(app: FastifyInstance) {
  const { db, settings } = app.deps;

  app.addHook("preHandler", async (req) => { requireSuperAdmin(req); });

  app.get("/overview", async (req) => {
    const a = requireSuperAdmin(req);
    const online = await onlineStatus(app);
    return db.tx(dbContext(a), async (c) => {
      const [orders] = (await c.query(`
        SELECT count(*) FILTER (WHERE status = 'created')::int AS open,
               count(*) FILTER (WHERE status = 'paid' AND paid_at > now() - interval '30 days')::int AS paid_30d,
               coalesce(sum(total_paise) FILTER (WHERE status = 'paid' AND paid_at > now() - interval '30 days'), 0)::bigint AS paid_30d_paise
        FROM billing_orders`)).rows;
      const [hooks] = (await c.query(`
        SELECT count(*)::int AS total_7d, count(*) FILTER (WHERE processed_at IS NULL)::int AS unprocessed
        FROM webhook_events WHERE received_at > now() - interval '7 days'`)).rows;
      const refundsDue = (await c.query("SELECT count(*)::int AS n FROM payments WHERE failure_reason LIKE 'Second payment%' AND status = 'captured'")).rows[0].n;
      return {
        online: { ...online, webhookSecretSet: !!app.deps.config.RAZORPAY_WEBHOOK_SECRET },
        orders: { ...orders, paid_30d_paise: Number(orders.paid_30d_paise) }, webhooks: hooks, refundsDue,
      };
    });
  });

  // ---- seller profile
  app.get("/profile", async (req) => {
    const a = requireSuperAdmin(req);
    return db.tx(dbContext(a), async (c) => {
      const p = await getProfile(c);
      return { profile: p, problems: profileProblems(p), states: GST_STATES };
    });
  });

  const text = (max: number) => z.string().trim().max(max).optional().or(z.literal("")).transform((v) => v || null);
  app.put("/profile", async (req) => {
    const a = requireSuperAdmin(req);
    const b = z.object({
      legalName: text(160), gstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{13}$/, "GSTIN must be 15 characters").optional().or(z.literal("")).transform((v) => v || null),
      address: text(400), stateCode: z.string().regex(/^[0-9]{2}$/).optional().or(z.literal("")).transform((v) => v || null),
      email: z.string().trim().email().max(254).optional().or(z.literal("")).transform((v) => v || null), phone: text(30),
      sacCode: z.string().regex(/^[0-9]{4,8}$/, "SAC code must be 4–8 digits").optional().or(z.literal("")).transform((v) => v || null),
      invoicePrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,6}$/, "Prefix: 1–6 letters or digits"),
      gstRateBp: z.number().int().min(0).max(2800),
    }).parse(req.body);
    if (b.stateCode && !GST_STATES[b.stateCode]) throw badRequest("Unknown state code.", "invalid_state");
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(
        `UPDATE billing_profile SET legal_name = $1, gstin = $2, address = $3, state_code = $4, email = $5, phone = $6, sac_code = $7,
           invoice_prefix = $8, gst_rate_bp = $9, updated_by = $10, updated_at = now() WHERE id RETURNING *`,
        [b.legalName, b.gstin, b.address, b.stateCode, b.email, b.phone, b.sacCode, b.invoicePrefix, b.gstRateBp, a.userId]);
      await audit(c, { ...meta(req, a), action: "platform.billing_profile_updated", targetType: "billing_profile", metadata: { ...b } });
      return { profile: r.rows[0], problems: profileProblems(r.rows[0]) };
    });
  });

  // ---- orders, invoices, webhooks
  app.get("/orders", async (req) => {
    const a = requireSuperAdmin(req);
    return db.tx(dbContext(a), async (c) => ({
      orders: (await c.query(`SELECT ${ORDER_COLS}, o.tenant_id, t.name AS tenant_name, o.provider_order_id
        FROM billing_orders o JOIN subscription_plans p ON p.id = o.plan_id JOIN tenants t ON t.id = o.tenant_id
        ORDER BY o.created_at DESC LIMIT 200`)).rows,
    }));
  });

  app.get("/invoices", async (req) => {
    const a = requireSuperAdmin(req);
    const { tenantId } = z.object({ tenantId: uuid.optional() }).parse(req.query);
    return db.tx(dbContext(a), async (c) => ({
      invoices: (await c.query(`
        SELECT i.id, i.invoice_number, i.status, i.total_paise, i.cgst_paise, i.sgst_paise, i.igst_paise, i.currency, i.issued_at, i.paid_at,
               i.tenant_id, t.name AS tenant_name, i.buyer_gstin
        FROM invoices i JOIN tenants t ON t.id = i.tenant_id WHERE ($1::uuid IS NULL OR i.tenant_id = $1)
        ORDER BY i.issued_at DESC NULLS LAST, i.created_at DESC LIMIT 300`, [tenantId ?? null])).rows,
    }));
  });

  app.get("/invoices/:id", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const inv = (await c.query("SELECT * FROM invoices WHERE id = $1", [id])).rows[0];
      if (!inv) throw notFound("Invoice not found");
      const payments = (await c.query("SELECT provider, method, reference, amount_paise, refunded_paise, status, captured_at, provider_payment_id FROM payments WHERE invoice_id = $1", [id])).rows;
      return { invoice: inv, payments };
    });
  });

  app.get("/webhooks", async (req) => {
    const a = requireSuperAdmin(req);
    return db.tx(dbContext(a), async (c) => ({
      events: (await c.query(`SELECT id, event_id, event_type, received_at, processed_at, processing_error FROM webhook_events
        WHERE provider = 'razorpay' ORDER BY received_at DESC LIMIT 100`)).rows,
    }));
  });

  // ---- coupons
  const couponBody = z.object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,40}$/, "Code: 3–40 letters, digits, - or _"),
    description: text(200),
    discountType: z.enum(["percent", "fixed"]),
    discountValue: z.number().int().min(1),
    validFrom: z.coerce.date().nullable().optional(),
    validUntil: z.coerce.date().nullable().optional(),
    maxRedemptions: z.number().int().min(1).nullable().optional(),
    applicablePlans: z.array(z.string().max(40)).max(20).default([]),
    oncePerTenant: z.boolean().default(true),
    isActive: z.boolean().default(true),
  }).refine((b) => b.discountType !== "percent" || b.discountValue <= 100, { message: "A percentage cannot exceed 100", path: ["discountValue"] });

  app.get("/coupons", async (req) => {
    const a = requireSuperAdmin(req);
    return db.tx(dbContext(a), async (c) => ({ coupons: (await c.query("SELECT * FROM coupons ORDER BY created_at DESC")).rows }));
  });

  app.post("/coupons", async (req, reply) => {
    const a = requireSuperAdmin(req);
    const b = couponBody.parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(
        `INSERT INTO coupons (code, description, discount_type, discount_value, valid_from, valid_until, max_redemptions, applicable_plans, once_per_tenant, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [b.code, b.description, b.discountType, b.discountValue, b.validFrom ?? null, b.validUntil ?? null, b.maxRedemptions ?? null, b.applicablePlans, b.oncePerTenant, b.isActive]);
      await audit(c, { ...meta(req, a), action: "platform.coupon_created", targetType: "coupon", targetId: r.rows[0].id, metadata: { code: b.code } });
      reply.status(201);
      return r.rows[0];
    });
  });

  app.patch("/coupons/:id", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const b = z.object({ isActive: z.boolean().optional(), validUntil: z.coerce.date().nullable().optional(), maxRedemptions: z.number().int().min(1).nullable().optional(), description: text(200) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const r = await c.query(
        `UPDATE coupons SET is_active = coalesce($2, is_active),
           valid_until = CASE WHEN $3::boolean THEN $4 ELSE valid_until END,
           max_redemptions = CASE WHEN $5::boolean THEN $6 ELSE max_redemptions END,
           description = coalesce($7, description) WHERE id = $1 RETURNING *`,
        [id, b.isActive ?? null, b.validUntil !== undefined, b.validUntil ?? null, b.maxRedemptions !== undefined, b.maxRedemptions ?? null, b.description ?? null]);
      if (!r.rowCount) throw notFound("Coupon not found");
      await audit(c, { ...meta(req, a), action: "platform.coupon_updated", targetType: "coupon", targetId: id, metadata: b });
      return r.rows[0];
    });
  });

  // ---- quote / manual payment for a client
  app.get("/tenants/:id/quote", async (req) => {
    requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const q = targetSchema.extend({ coupon: couponCode }).parse(req.query);
    return db.tx(SYSTEM_CONTEXT, (c) => quote(c, id, q, q.coupon));
  });

  app.post("/tenants/:id/manual-payment", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const b = targetSchema.extend({
      couponCode,
      method: z.enum(["bank_transfer", "upi", "cheque", "cash", "other"]),
      reference: z.string().trim().min(3).max(120),
      /** The amount received; must equal the quoted total so the invoice matches the money. */
      amountPaise: z.number().int().min(1),
    }).parse(req.body);
    const s = await settings.get();
    return db.tx(SYSTEM_CONTEXT, async (c) => {
      const t = await c.query("SELECT 1 FROM tenants WHERE id = $1 AND deleted_at IS NULL", [id]);
      if (!t.rowCount) throw notFound("Client not found");
      const { order, quote: q } = await createOrder(c, {
        tenantId: id, userId: null, target: b, couponCode: b.couponCode, idempotencyKey: `manual-${randomUUID()}`, provider: "manual", expiryHours: 1,
      });
      if (b.amountPaise !== q.totalPaise) throw badRequest(`The amount received must equal the total of ₹${(q.totalPaise / 100).toFixed(2)} (including GST).`, "amount_mismatch");
      const r = await fulfilOrder(c, order.id, { provider: "manual", amountPaise: b.amountPaise, method: b.method, reference: b.reference, recordedBy: a.userId }, s["billing.grace_period_days"]);
      await audit(c, { ...meta(req, a), tenantId: id, action: "platform.manual_payment_recorded", targetType: "billing_order", targetId: order.id,
        metadata: { method: b.method, reference: b.reference, amountPaise: b.amountPaise, invoiceId: r.invoiceId } });
      return { orderId: order.id, ...r };
    });
  });

  // ---- refunds
  app.post("/payments/:id/refund", async (req) => {
    const a = requireSuperAdmin(req);
    const { id } = idParam.parse(req.params);
    const b = z.object({ amountPaise: z.number().int().min(100), reason: z.string().trim().min(3).max(200) }).parse(req.body);
    const p = (await db.tx(dbContext(a), (c) => c.query("SELECT * FROM payments WHERE id = $1", [id]))).rows[0];
    if (!p) throw notFound("Payment not found");
    if (p.provider !== "razorpay" || !p.provider_payment_id) throw badRequest("Only Razorpay payments can be refunded here. Refund manual payments outside Lensmon AI.", "not_refundable");
    if (!["captured", "partially_refunded"].includes(p.status)) throw badRequest("This payment cannot be refunded.", "not_refundable");
    if (b.amountPaise > Number(p.amount_paise) - Number(p.refunded_paise)) throw badRequest("The refund is larger than the amount left on this payment.", "refund_too_large");
    if (!app.deps.razorpay) throw conflict("Razorpay is not configured.", "online_payment_unavailable");
    await requireFreshCode(app.deps, req, a, "refund");
    let refund;
    try { refund = await app.deps.razorpay.refund(p.provider_payment_id, b.amountPaise, { reason: b.reason, payment_id: p.id }); } catch (err) { throw providerError(err); }
    return db.tx(dbContext(a), async (c) => {
      if (refund.status === "processed") await applyRefund(c, p.provider_payment_id, null, refund.amount);
      await audit(c, { ...meta(req, a), tenantId: p.tenant_id, action: "platform.refund_requested", targetType: "payment", targetId: id,
        metadata: { amountPaise: b.amountPaise, reason: b.reason, refundId: refund.id, status: refund.status } });
      return { refundId: refund.id, status: refund.status };
    });
  });
}
