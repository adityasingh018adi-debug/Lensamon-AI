/**
 * Billing core: quotes, checkout orders, fulfilment (payment → subscription → GST invoice) and
 * scheduled plan changes. Every function takes a client in platform context and filters by
 * tenant explicitly; client routes check permissions before calling in.
 *
 * Model (prepaid, no auto-debit):
 *  - purchase: no paid period running (none, trial, expired, suspended). A trial's unused days are
 *    kept: the paid period runs from the trial's end.
 *  - renewal:  same plan, cycle and cameras, or any choice once the paid period has ended (grace).
 *              The new period starts where the current one ends.
 *  - upgrade:  a higher monthly value on the same or a longer cycle while a period is running.
 *              Starts now; the unused value of the current period is credited.
 *  - smaller plan, fewer extra cameras or a shorter cycle: scheduled for the end of the period.
 */
import type pg from "pg";
import { addMonths } from "../lib/subscriptions.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { financialYear, GST_STATES, invoiceNumber, placeOfSupply, splitTax } from "./gst.js";

export type PaidCycle = "monthly" | "quarterly" | "yearly";
export const CYCLE_MONTHS: Record<PaidCycle, number> = { monthly: 1, quarterly: 3, yearly: 12 };
export type Target = { planCode: string; billingCycle: PaidCycle; extraCameras: number };
export type OrderKind = "purchase" | "renewal" | "upgrade";

export const MIN_ORDER_PAISE = 100; // Razorpay's minimum order amount is ₹1.

type Plan = {
  id: string; code: string; name: string; camera_limit: number | null; is_custom: boolean; is_public: boolean; is_active: boolean;
  price_monthly_paise: string | null; price_quarterly_paise: string | null; price_yearly_paise: string | null;
  extra_camera_monthly_paise: string | null;
};

export type CurrentSub = {
  id: string; plan_id: string; status: string; effective_status: string; billing_cycle: string;
  camera_limit: number; extra_cameras: number; price_paise: string; monthly_value_paise: string;
  current_period_start: Date; current_period_end: Date; trial_ends_at: Date | null;
  scheduled_change: Record<string, unknown> | null; cancel_at_period_end: boolean;
};

export type BillingProfile = {
  legal_name: string | null; gstin: string | null; address: string | null; state_code: string | null;
  email: string | null; phone: string | null; sac_code: string | null; invoice_prefix: string; gst_rate_bp: number;
};

export async function getProfile(c: pg.PoolClient): Promise<BillingProfile> {
  return (await c.query("SELECT * FROM billing_profile WHERE id")).rows[0];
}

/** What is missing before invoices can be issued (empty = ready). */
export function profileProblems(p: BillingProfile): string[] {
  const out: string[] = [];
  if (!p.legal_name) out.push("seller legal name");
  if (!p.address) out.push("seller address");
  if (!p.state_code) out.push("seller state");
  if (p.gstin && !p.sac_code) out.push("SAC code (required on tax invoices)");
  if (p.gstin && p.state_code && p.gstin.slice(0, 2) !== p.state_code) out.push("seller state must match the GSTIN's state code");
  return out;
}

/** GST is charged only when the seller is GST-registered. */
export const effectiveRateBp = (p: BillingProfile) => (p.gstin ? p.gst_rate_bp : 0);

export async function currentSub(c: pg.PoolClient, tenantId: string): Promise<CurrentSub | null> {
  return (await c.query(
    `SELECT id, plan_id, status, effective_status, billing_cycle, camera_limit, extra_cameras, price_paise, monthly_value_paise,
            current_period_start, current_period_end, trial_ends_at, scheduled_change, cancel_at_period_end
     FROM current_subscriptions WHERE tenant_id = $1 AND status IN ('trialing', 'active', 'past_due', 'suspended')`, [tenantId])).rows[0] ?? null;
}

const isPaidLive = (s: CurrentSub | null): boolean =>
  !!s && s.status !== "trialing" && ["active", "past_due"].includes(s.effective_status);

function cycleMonths(cycle: string): number {
  return (CYCLE_MONTHS as Record<string, number>)[cycle] ?? 0; // custom (manual) cycles count as 0
}

async function loadPlan(c: pg.PoolClient, code: string, cur: CurrentSub | null): Promise<Plan> {
  const plan = (await c.query("SELECT * FROM subscription_plans WHERE code = $1", [code])).rows[0] as Plan | undefined;
  if (!plan || !plan.is_active) throw badRequest("This plan is not available.", "unknown_plan");
  if (!plan.is_public && plan.id !== cur?.plan_id) throw badRequest("This plan is not available.", "unknown_plan");
  if (plan.is_custom || plan.camera_limit === null) {
    throw badRequest(`${plan.name} is priced per agreement. Please contact Lensmon AI sales.`, "custom_plan");
  }
  return plan;
}

function prices(plan: Plan, target: Target) {
  const col = { monthly: plan.price_monthly_paise, quarterly: plan.price_quarterly_paise, yearly: plan.price_yearly_paise }[target.billingCycle];
  if (col === null) throw badRequest(`${plan.name} is not offered with ${target.billingCycle} billing.`, "cycle_unavailable");
  let extras = 0;
  if (target.extraCameras > 0) {
    if (plan.extra_camera_monthly_paise === null) throw badRequest(`${plan.name} does not offer extra cameras.`, "extras_unavailable");
    extras = Number(plan.extra_camera_monthly_paise) * target.extraCameras * CYCLE_MONTHS[target.billingCycle];
  }
  return { plan: Number(col), extras };
}

async function camerasInUse(c: pg.PoolClient, tenantId: string): Promise<number> {
  return (await c.query("SELECT count(*)::int AS n FROM cameras WHERE tenant_id = $1 AND deleted_at IS NULL", [tenantId])).rows[0].n;
}

type CouponRow = { id: string; code: string; description: string | null; discount_type: "percent" | "fixed"; discount_value: string };

async function findCoupon(c: pg.PoolClient, tenantId: string, code: string, planCode: string): Promise<CouponRow> {
  const k = (await c.query("SELECT * FROM coupons WHERE code = $1", [code.trim()])).rows[0];
  const invalid = () => badRequest("This coupon code is not valid.", "invalid_coupon");
  if (!k || !k.is_active) throw invalid();
  const now = Date.now();
  if (k.valid_from && new Date(k.valid_from).getTime() > now) throw invalid();
  if (k.valid_until && new Date(k.valid_until).getTime() < now) throw badRequest("This coupon has expired.", "coupon_expired");
  if (k.max_redemptions !== null && k.redemptions >= k.max_redemptions) throw badRequest("This coupon has been fully used.", "coupon_exhausted");
  if (k.applicable_plans.length && !k.applicable_plans.includes(planCode)) throw badRequest("This coupon does not apply to this plan.", "coupon_not_applicable");
  if (k.once_per_tenant) {
    const used = await c.query("SELECT 1 FROM coupon_redemptions WHERE coupon_id = $1 AND tenant_id = $2", [k.id, tenantId]);
    if (used.rowCount) throw badRequest("Your account has already used this coupon.", "coupon_used");
  }
  return k;
}

export type Quote = {
  kind: OrderKind;
  plan: { id: string; code: string; name: string };
  billingCycle: PaidCycle;
  cameraLimit: number;
  extraCameras: number;
  planPricePaise: number;
  extrasPricePaise: number;
  creditPaise: number;
  coupon: { id: string; code: string; description: string | null } | null;
  discountPaise: number;
  subtotalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  gstRateBp: number;
  placeOfSupply: string;
  periodStart: string;
  periodEnd: string;
  currentSubscriptionId: string | null;
  camerasInUse: number;
};

/** Prices a purchase / renewal / upgrade. Throws a clear 400 when the choice is not allowed now. */
export async function quote(c: pg.PoolClient, tenantId: string, target: Target, couponCode?: string | null, now = new Date()): Promise<Quote> {
  const profile = await getProfile(c);
  const problems = profileProblems(profile);
  if (problems.length) throw conflict("Billing is not set up yet: Lensmon AI has not completed its invoice details.", "billing_not_configured");

  const cur = await currentSub(c, tenantId);
  const plan = await loadPlan(c, target.planCode, cur);
  const p = prices(plan, target);
  const base = p.plan + p.extras;
  const totalCameras = plan.camera_limit! + target.extraCameras;
  const used = await camerasInUse(c, tenantId);
  if (used > totalCameras) {
    throw badRequest(`You have ${used} cameras, but this choice allows ${totalCameras}. Remove cameras or add extra cameras first.`, "too_many_cameras");
  }

  const months = CYCLE_MONTHS[target.billingCycle];
  let kind: OrderKind = "purchase";
  let credit = 0;
  let anchor = now;
  let start = now;

  if (cur && isPaidLive(cur)) {
    const end = new Date(cur.current_period_end);
    const ended = end <= now;
    const sameTerms = cur.plan_id === plan.id && cur.billing_cycle === target.billingCycle
      && cur.extra_cameras === target.extraCameras && cur.camera_limit === plan.camera_limit;
    if (cur.scheduled_change && !ended) {
      throw conflict(`A plan change is scheduled for ${end.toISOString().slice(0, 10)}. Cancel it first to renew or change your plan now.`, "scheduled_change_pending");
    }
    if (ended || sameTerms) {
      kind = "renewal";
      anchor = start = end;
    } else {
      const curMonthly = Number(cur.monthly_value_paise);
      const newMonthly = base / months;
      if (months >= cycleMonths(cur.billing_cycle) && newMonthly > curMonthly) {
        kind = "upgrade";
        const startMs = new Date(cur.current_period_start).getTime();
        const total = Math.max(1, end.getTime() - startMs);
        const remaining = Math.max(0, end.getTime() - now.getTime());
        credit = Math.min(base, Math.floor((Number(cur.price_paise) * remaining) / total));
      } else {
        throw badRequest(
          `A smaller plan, fewer extra cameras or a shorter billing cycle starts when your current period ends on ${end.toISOString().slice(0, 10)}. Schedule the change instead.`,
          "change_at_period_end");
      }
    }
  } else if (cur && cur.status === "trialing" && cur.effective_status === "trialing" && cur.trial_ends_at) {
    anchor = new Date(cur.trial_ends_at); // keep the rest of the trial
  }
  let periodEnd = addMonths(anchor, months);
  if (periodEnd <= now) { start = now; periodEnd = addMonths(now, months); }

  let coupon: CouponRow | null = null;
  let discount = 0;
  if (couponCode && couponCode.trim()) {
    coupon = await findCoupon(c, tenantId, couponCode, plan.code);
    const x = base - credit;
    discount = coupon.discount_type === "percent" ? Math.floor((x * Number(coupon.discount_value)) / 100) : Math.min(x, Number(coupon.discount_value));
  }
  const subtotal = base - credit - discount;

  const t = (await c.query("SELECT gstin, state FROM tenants WHERE id = $1", [tenantId])).rows[0];
  const pos = placeOfSupply({ gstin: t?.gstin, state: t?.state }, profile.state_code!);
  const rate = effectiveRateBp(profile);
  const tax = splitTax(subtotal, rate, profile.state_code!, pos);
  const total = subtotal + tax.tax;
  if (total < MIN_ORDER_PAISE) {
    throw badRequest("The amount to pay is below ₹1, which cannot be collected online. Please contact Lensmon AI support.", "amount_too_small");
  }

  return {
    kind, plan: { id: plan.id, code: plan.code, name: plan.name }, billingCycle: target.billingCycle,
    cameraLimit: plan.camera_limit!, extraCameras: target.extraCameras,
    planPricePaise: p.plan, extrasPricePaise: p.extras, creditPaise: credit,
    coupon: coupon ? { id: coupon.id, code: coupon.code, description: coupon.description } : null, discountPaise: discount,
    subtotalPaise: subtotal, cgstPaise: tax.cgst, sgstPaise: tax.sgst, igstPaise: tax.igst, totalPaise: total,
    gstRateBp: rate, placeOfSupply: pos, periodStart: start.toISOString(), periodEnd: periodEnd.toISOString(),
    currentSubscriptionId: cur?.id ?? null, camerasInUse: used,
  };
}

export type OrderRow = {
  id: string; tenant_id: string; subscription_id: string | null; kind: OrderKind; plan_id: string; billing_cycle: PaidCycle;
  camera_limit: number; extra_cameras: number; plan_price_paise: string; extras_price_paise: string; credit_paise: string;
  coupon_id: string | null; discount_paise: string; subtotal_paise: string; cgst_paise: string; sgst_paise: string;
  igst_paise: string; total_paise: string; currency: string; place_of_supply: string | null; provider: "razorpay" | "manual";
  provider_order_id: string | null; idempotency_key: string; status: string; expires_at: Date; paid_at: Date | null;
};

/**
 * Creates (or, for a repeated idempotency key, returns) an unpaid order. The caller then asks
 * Razorpay for an order id. Reusing a key with a different choice is refused.
 */
export async function createOrder(
  c: pg.PoolClient,
  args: { tenantId: string; userId: string | null; target: Target; couponCode?: string | null; idempotencyKey: string; provider: "razorpay" | "manual"; expiryHours: number },
): Promise<{ order: OrderRow; quote: Quote; reused: boolean }> {
  const q = await quote(c, args.tenantId, args.target, args.couponCode);
  const existing = (await c.query("SELECT * FROM billing_orders WHERE tenant_id = $1 AND idempotency_key = $2 FOR UPDATE",
    [args.tenantId, args.idempotencyKey])).rows[0] as OrderRow | undefined;
  if (existing) {
    const same = existing.plan_id === q.plan.id && existing.billing_cycle === q.billingCycle && existing.extra_cameras === q.extraCameras
      && (existing.coupon_id ?? null) === (q.coupon?.id ?? null) && existing.provider === args.provider;
    if (!same) throw conflict("This checkout key was already used for a different choice. Start checkout again.", "idempotency_key_reused");
    return { order: existing, quote: q, reused: true };
  }
  const r = await c.query(
    `INSERT INTO billing_orders (tenant_id, subscription_id, kind, plan_id, billing_cycle, camera_limit, extra_cameras,
       plan_price_paise, extras_price_paise, credit_paise, coupon_id, discount_paise, subtotal_paise, cgst_paise, sgst_paise,
       igst_paise, total_paise, place_of_supply, provider, idempotency_key, expires_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20, now() + make_interval(hours => $21::int), $22)
     RETURNING *`,
    [args.tenantId, q.currentSubscriptionId, q.kind, q.plan.id, q.billingCycle, q.cameraLimit, q.extraCameras,
     q.planPricePaise, q.extrasPricePaise, q.creditPaise, q.coupon?.id ?? null, q.discountPaise, q.subtotalPaise,
     q.cgstPaise, q.sgstPaise, q.igstPaise, q.totalPaise, q.placeOfSupply, args.provider, args.idempotencyKey,
     args.expiryHours, args.userId]);
  return { order: r.rows[0], quote: q, reused: false };
}

export type PaymentInput = {
  provider: "razorpay" | "manual";
  providerPaymentId?: string | null;
  amountPaise: number;
  currency?: string;
  method?: string | null;
  reference?: string | null;
  raw?: Record<string, unknown> | null;
  recordedBy?: string | null;
};

export type FulfilResult = { status: "fulfilled" | "already_paid" | "duplicate_payment"; invoiceId: string | null; subscriptionId: string | null };

/**
 * Marks an order paid exactly once: records the payment, starts or extends the subscription and
 * issues the GST invoice, all in the caller's transaction. Safe to call again for the same payment
 * (webhook retries, the browser callback and reconciliation can all arrive).
 */
export async function fulfilOrder(c: pg.PoolClient, orderId: string, pay: PaymentInput, graceDays: number, now = new Date()): Promise<FulfilResult> {
  const order = (await c.query("SELECT * FROM billing_orders WHERE id = $1 FOR UPDATE", [orderId])).rows[0] as OrderRow | undefined;
  if (!order) throw notFound("Order not found");

  if (order.status === "paid") {
    const prior = (await c.query("SELECT provider_payment_id FROM payments WHERE billing_order_id = $1 AND status IN ('captured','refunded','partially_refunded')", [order.id])).rows;
    const inv = (await c.query("SELECT id, subscription_id FROM invoices WHERE billing_order_id = $1", [order.id])).rows[0];
    if (pay.providerPaymentId && !prior.some((p) => p.provider_payment_id === pay.providerPaymentId)) {
      // A second successful payment for an order that is already paid: keep the record so it is refunded.
      await c.query(
        `INSERT INTO payments (tenant_id, billing_order_id, provider, provider_order_id, provider_payment_id, amount_paise, currency, status, method, captured_at, failure_reason, raw)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'captured', $8, now(), 'Second payment for an order that was already paid: refund it.', $9)
         ON CONFLICT (provider_payment_id) DO NOTHING`,
        [order.tenant_id, order.id, pay.provider, order.provider_order_id, pay.providerPaymentId, pay.amountPaise, pay.currency ?? "INR", pay.method ?? null, pay.raw ?? null]);
      await audit(c, { tenantId: order.tenant_id, actorUserId: null, action: "billing.duplicate_payment", targetType: "billing_order", targetId: order.id, metadata: { paymentId: pay.providerPaymentId } });
      return { status: "duplicate_payment", invoiceId: inv?.id ?? null, subscriptionId: inv?.subscription_id ?? null };
    }
    return { status: "already_paid", invoiceId: inv?.id ?? null, subscriptionId: inv?.subscription_id ?? null };
  }
  if (pay.amountPaise !== Number(order.total_paise) || (pay.currency ?? "INR") !== order.currency) {
    throw badRequest(`Payment amount ${pay.amountPaise} does not match the order total ${order.total_paise}.`, "amount_mismatch");
  }

  // ---- subscription
  const months = CYCLE_MONTHS[order.billing_cycle];
  const cur = await currentSub(c, order.tenant_id);
  let anchor = now, start = now;
  if (order.kind !== "upgrade" && cur && isPaidLive(cur)) {
    anchor = start = new Date(cur.current_period_end); // renewal: continue from the current end
  } else if (order.kind !== "upgrade" && cur?.status === "trialing" && cur.effective_status === "trialing" && cur.trial_ends_at) {
    anchor = new Date(cur.trial_ends_at);
  }
  let end = addMonths(anchor, months);
  if (end <= now) { start = now; end = addMonths(now, months); }
  const grace = new Date(end.getTime() + graceDays * 86_400_000);
  const price = Number(order.plan_price_paise) + Number(order.extras_price_paise);

  const note = pay.provider === "razorpay" ? `Paid online via Razorpay (${order.kind})`
    : `Payment recorded by Lensmon AI: ${pay.method ?? "manual"}${pay.reference ? `, ref. ${pay.reference}` : ""} (${order.kind})`;
  let subscriptionId: string;
  const extendInPlace = cur && isPaidLive(cur) && order.kind !== "upgrade" && cur.plan_id === order.plan_id
    && cur.billing_cycle === order.billing_cycle && cur.camera_limit === order.camera_limit && cur.extra_cameras === order.extra_cameras;
  if (extendInPlace) {
    await c.query(
      `UPDATE subscriptions SET status = 'active', current_period_end = $2, grace_period_ends_at = $3, price_paise = $4,
         scheduled_change = NULL, cancel_at_period_end = false, notes = $5 WHERE id = $1`, [cur!.id, end, grace, price, note]);
    subscriptionId = cur!.id;
  } else {
    if (cur) await c.query("UPDATE subscriptions SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [cur.id]);
    const r = await c.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, camera_limit, extra_cameras, price_paise,
         current_period_start, current_period_end, grace_period_ends_at, notes)
       VALUES ($1, $2, 'active', $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [order.tenant_id, order.plan_id, order.billing_cycle, order.camera_limit, order.extra_cameras, price, start, end, grace,
       note]);
    subscriptionId = r.rows[0].id;
  }

  // ---- payment
  const payment = (await c.query(
    `INSERT INTO payments (tenant_id, subscription_id, billing_order_id, provider, provider_order_id, provider_payment_id, amount_paise,
       currency, status, method, captured_at, raw, reference, recorded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'captured', $9, now(), $10, $11, $12)
     ON CONFLICT (provider_payment_id) DO UPDATE SET status = 'captured', subscription_id = EXCLUDED.subscription_id,
       billing_order_id = EXCLUDED.billing_order_id, captured_at = now(), failure_reason = NULL, method = EXCLUDED.method
     RETURNING id`,
    [order.tenant_id, subscriptionId, order.id, pay.provider, order.provider_order_id, pay.providerPaymentId ?? null, pay.amountPaise,
     pay.currency ?? "INR", pay.method ?? null, pay.raw ?? null, pay.reference ?? null, pay.recordedBy ?? null])).rows[0];

  // ---- invoice
  const invoiceId = await issueInvoice(c, order, subscriptionId, start, end, now);
  await c.query("UPDATE payments SET invoice_id = $2 WHERE id = $1", [payment.id, invoiceId]);
  await c.query("UPDATE billing_orders SET status = 'paid', paid_at = now(), failure_reason = NULL, subscription_id = coalesce(subscription_id, $2) WHERE id = $1",
    [order.id, subscriptionId]);

  if (order.coupon_id) {
    const red = await c.query(
      `INSERT INTO coupon_redemptions (coupon_id, tenant_id, billing_order_id, discount_paise) VALUES ($1, $2, $3, $4)
       ON CONFLICT (billing_order_id) DO NOTHING`, [order.coupon_id, order.tenant_id, order.id, order.discount_paise]);
    if (red.rowCount) await c.query("UPDATE coupons SET redemptions = redemptions + 1 WHERE id = $1", [order.coupon_id]);
  }
  await audit(c, {
    tenantId: order.tenant_id, actorUserId: pay.recordedBy ?? null, action: "billing.order_paid", targetType: "billing_order", targetId: order.id,
    metadata: { kind: order.kind, provider: pay.provider, amountPaise: pay.amountPaise, invoiceId, subscriptionId },
  });
  return { status: "fulfilled", invoiceId, subscriptionId };
}

const CYCLE_LABEL: Record<string, string> = { monthly: "monthly", quarterly: "quarterly", yearly: "yearly" };
const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

async function issueInvoice(c: pg.PoolClient, order: OrderRow, subscriptionId: string, start: Date, end: Date, now: Date): Promise<string> {
  const profile = await getProfile(c);
  const t = (await c.query("SELECT name, legal_name, gstin, address_line, city, state, pincode, contact_email FROM tenants WHERE id = $1", [order.tenant_id])).rows[0];
  const plan = (await c.query("SELECT name FROM subscription_plans WHERE id = $1", [order.plan_id])).rows[0];
  const fy = financialYear(now);
  const n = (await c.query(
    `INSERT INTO invoice_series (financial_year, last_number) VALUES ($1, 1)
     ON CONFLICT (financial_year) DO UPDATE SET last_number = invoice_series.last_number + 1 RETURNING last_number`, [fy])).rows[0].last_number;
  const number = invoiceNumber(profile.invoice_prefix, fy, n);
  const period = `${day(start)} to ${day(end)}`;
  const lines = [{ description: `${plan.name} plan, ${order.camera_limit} cameras, ${CYCLE_LABEL[order.billing_cycle]} (${period})`, sac: profile.sac_code, amount_paise: Number(order.plan_price_paise) }];
  if (order.extra_cameras > 0) {
    lines.push({ description: `${order.extra_cameras} extra camera${order.extra_cameras > 1 ? "s" : ""}, ${CYCLE_LABEL[order.billing_cycle]} (${period})`, sac: profile.sac_code, amount_paise: Number(order.extras_price_paise) });
  }
  const seller = { legal_name: profile.legal_name, gstin: profile.gstin, address: profile.address, state_code: profile.state_code,
    state: profile.state_code ? GST_STATES[profile.state_code] : null, email: profile.email, phone: profile.phone, sac_code: profile.sac_code };
  const buyer = { name: t.legal_name || t.name, gstin: t.gstin, email: t.contact_email,
    address: [t.address_line, t.city, t.state, t.pincode].filter(Boolean).join(", ") || null };
  const r = await c.query(
    `INSERT INTO invoices (tenant_id, subscription_id, billing_order_id, invoice_number, status, period_start, period_end,
       subtotal_paise, credit_paise, discount_paise, cgst_paise, sgst_paise, igst_paise, total_paise, currency, buyer_gstin,
       place_of_supply, line_items, seller, buyer, gst_rate_bp, issued_at, due_at, paid_at)
     VALUES ($1, $2, $3, $4, 'paid', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $21, $21) RETURNING id`,
    [order.tenant_id, subscriptionId, order.id, number, start, end,
     Number(order.plan_price_paise) + Number(order.extras_price_paise), order.credit_paise, order.discount_paise,
     order.cgst_paise, order.sgst_paise, order.igst_paise, order.total_paise, order.currency, t.gstin, order.place_of_supply,
     JSON.stringify(lines), seller, buyer, effectiveRateBp(profile), now]);
  return r.rows[0].id;
}

/** Schedules a smaller plan / fewer cameras / shorter cycle for the end of the paid period. */
export async function scheduleChange(c: pg.PoolClient, tenantId: string, userId: string, target: Target): Promise<Record<string, unknown>> {
  const cur = await currentSub(c, tenantId);
  if (!cur || !isPaidLive(cur) || new Date(cur.current_period_end) <= new Date()) {
    throw badRequest("Changes can be scheduled only while a paid period is running. Choose a plan and pay instead.", "no_paid_period");
  }
  const plan = await loadPlan(c, target.planCode, cur);
  const p = prices(plan, target);
  const total = plan.camera_limit! + target.extraCameras;
  if (cur.plan_id === plan.id && cur.billing_cycle === target.billingCycle && cur.extra_cameras === target.extraCameras) {
    throw badRequest("That is your current plan.", "no_change");
  }
  const used = await camerasInUse(c, tenantId);
  if (used > total) throw badRequest(`You have ${used} cameras, but this choice allows ${total}. Remove cameras first.`, "too_many_cameras");
  const change = {
    plan_id: plan.id, plan_code: plan.code, plan_name: plan.name, billing_cycle: target.billingCycle, camera_limit: plan.camera_limit,
    extra_cameras: target.extraCameras, price_paise: p.plan + p.extras, requested_by: userId, requested_at: new Date().toISOString(),
    effective_at: new Date(cur.current_period_end).toISOString(),
  };
  await c.query("UPDATE subscriptions SET scheduled_change = $2 WHERE id = $1", [cur.id, change]);
  return change;
}
