/**
 * Billing worker jobs (run every minute by the worker):
 *  - lifecycle: apply scheduled plan changes at period end; active → past_due (grace) → suspended;
 *    trials and cancelled subscriptions → expired.
 *  - reminders: renewal / trial-ending / past-due / suspended / expired emails, once each per period.
 *  - reconcile: unpaid Razorpay orders are checked against Razorpay, so a payment whose webhook
 *    and browser callback were both lost is still activated; stale orders expire.
 */
import type pg from "pg";
import type { Db } from "../db.js";
import { SYSTEM_CONTEXT } from "../db.js";
import { audit } from "../lib/audit.js";
import type { RazorpayClient } from "../billing/razorpay.js";
import { settlePayment } from "../billing/settle.js";

type Logger = { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };

export async function runLifecycle(db: Db, graceDays: number, now = new Date()) {
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    // 1. Scheduled changes take effect when the paid period ends (the renewal is then paid at the new price).
    const changed = (await c.query(`
      UPDATE subscriptions s SET plan_id = p.id, billing_cycle = s.scheduled_change->>'billing_cycle',
             camera_limit = (s.scheduled_change->>'camera_limit')::int, extra_cameras = (s.scheduled_change->>'extra_cameras')::int,
             price_paise = (s.scheduled_change->>'price_paise')::bigint, scheduled_change = NULL
      FROM subscription_plans p
      WHERE p.id = (s.scheduled_change->>'plan_id')::uuid AND s.scheduled_change IS NOT NULL
        AND s.status IN ('active', 'past_due') AND s.current_period_end <= $1
      RETURNING s.id, s.tenant_id`, [now])).rows;
    // 2. Paid period over, not cancelled: grace period (service continues, renewal requested).
    const pastDue = (await c.query(`
      UPDATE subscriptions SET status = 'past_due',
             grace_period_ends_at = coalesce(grace_period_ends_at, current_period_end + make_interval(days => $2::int))
      WHERE status = 'active' AND current_period_end <= $1 AND NOT cancel_at_period_end
      RETURNING id, tenant_id`, [now, graceDays])).rows;
    // 3. Cancelled at period end, or trial over: expired.
    const expired = (await c.query(`
      UPDATE subscriptions SET status = 'expired'
      WHERE current_period_end <= $1 AND (status = 'trialing' OR (status IN ('active', 'past_due') AND cancel_at_period_end))
      RETURNING id, tenant_id`, [now])).rows;
    // 4. Grace over: suspended (live view and AI stop; data is kept; paying restores service).
    const suspended = (await c.query(`
      UPDATE subscriptions SET status = 'suspended'
      WHERE status = 'past_due' AND coalesce(grace_period_ends_at, current_period_end) <= $1
      RETURNING id, tenant_id`, [now])).rows;
    for (const [action, rows] of [["billing.scheduled_change_applied", changed], ["billing.past_due", pastDue], ["billing.expired", expired], ["billing.suspended", suspended]] as const) {
      for (const r of rows) await audit(c, { tenantId: r.tenant_id, actorUserId: null, action, targetType: "subscription", targetId: r.id });
    }
    return { changed: changed.length, pastDue: pastDue.length, expired: expired.length, suspended: suspended.length };
  });
}

type ReminderKind = "renewal_7d" | "renewal_1d" | "trial_3d" | "past_due" | "suspended" | "expired";

const dayText = (d: Date) => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

function message(kind: ReminderKind, s: { plan_name: string; current_period_end: Date; grace_period_ends_at: Date | null }, link: string) {
  const end = dayText(s.current_period_end);
  const lines: Record<ReminderKind, [string, string]> = {
    renewal_7d: [`Your Lensmon AI subscription ends on ${end}`, `Your ${s.plan_name} plan is paid until ${end}. Renew it from the subscription page to keep live view and AI alerts running without a break.`],
    renewal_1d: [`Your Lensmon AI subscription ends tomorrow (${end})`, `Your ${s.plan_name} plan is paid until ${end}. Please renew it from the subscription page.`],
    trial_3d: [`Your Lensmon AI trial ends on ${end}`, `Your free trial ends on ${end}. Choose a plan on the subscription page to keep using Lensmon AI.`],
    past_due: [`Your Lensmon AI subscription needs renewal`, `Your ${s.plan_name} plan ended on ${end}. Service continues until ${s.grace_period_ends_at ? dayText(s.grace_period_ends_at) : "the end of the grace period"}; after that live view and AI alerts stop until you renew.`],
    suspended: [`Your Lensmon AI service is suspended`, `Your subscription was not renewed, so live view and AI alerts have stopped. Your cameras, settings and history are kept. Renew from the subscription page to restore service.`],
    expired: [`Your Lensmon AI subscription has ended`, `Your ${s.plan_name} subscription ended on ${end}. Choose a plan on the subscription page to continue.`],
  };
  const [subject, body] = lines[kind];
  return { subject, body: `${body}\n\nSubscription: ${link}\n\nThis is an automatic message from Lensmon AI.` };
}

/** Queues reminder emails to the client's billing admins (sent by the email job with retries). */
export async function queueReminders(db: Db, appOrigin: string, firstReminderDays: number, now = new Date()) {
  const link = `${appOrigin.replace(/\/+$/, "")}/app/subscription`;
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    const due = (await c.query(`
      SELECT s.id, s.tenant_id, s.status, s.current_period_end, s.grace_period_ends_at, p.name AS plan_name,
        CASE
          WHEN s.status = 'trialing' AND s.current_period_end > $1 AND s.current_period_end <= $1::timestamptz + interval '3 days' THEN 'trial_3d'
          WHEN s.status = 'active' AND NOT s.cancel_at_period_end AND s.current_period_end > $1 AND s.current_period_end <= $1::timestamptz + interval '1 day' THEN 'renewal_1d'
          WHEN s.status = 'active' AND NOT s.cancel_at_period_end AND s.current_period_end > $1 AND s.current_period_end <= $1::timestamptz + make_interval(days => $2::int) THEN 'renewal_7d'
          WHEN s.status = 'past_due' THEN 'past_due'
          WHEN s.status = 'suspended' THEN 'suspended'
          WHEN s.status = 'expired' AND s.current_period_end > $1::timestamptz - interval '7 days' THEN 'expired'
        END AS kind
      FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id JOIN tenants t ON t.id = s.tenant_id AND t.deleted_at IS NULL
      WHERE s.status IN ('trialing', 'active', 'past_due', 'suspended', 'expired') AND s.current_period_end > $1::timestamptz - interval '120 days'`,
      [now, firstReminderDays])).rows.filter((r) => r.kind);
    let queued = 0;
    for (const s of due) {
      // Only the latest subscription row of a tenant gets reminders (an old expired row may sit behind a new one).
      const latest = (await c.query("SELECT id FROM subscriptions WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1", [s.tenant_id])).rows[0];
      if (latest?.id !== s.id) continue;
      const users = await billingAdmins(c, s.tenant_id);
      const ins = await c.query(
        `INSERT INTO billing_reminders (tenant_id, subscription_id, kind, period_end, recipients) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (subscription_id, kind, period_end) DO NOTHING RETURNING id`, [s.tenant_id, s.id, s.kind, s.current_period_end, users.length]);
      if (!ins.rowCount) continue;
      const m = message(s.kind, s, link);
      for (const u of users) {
        await c.query(
          `INSERT INTO notifications (tenant_id, user_id, channel, template, recipient, subject, body, status, next_retry_at, dedup_key)
           VALUES ($1, $2, 'email', $3, $4, $5, $6, 'pending', now(), $7) ON CONFLICT DO NOTHING`,
          [s.tenant_id, u.id, `billing.${s.kind}`, u.email, m.subject, m.body, `billing:${ins.rows[0].id}:${u.id}`]);
        queued++;
      }
    }
    return { reminders: queued };
  });
}

async function billingAdmins(c: pg.PoolClient, tenantId: string): Promise<{ id: string; email: string }[]> {
  return (await c.query(`
    SELECT id, email FROM tenant_users
    WHERE tenant_id = $1 AND status = 'active' AND deleted_at IS NULL
      AND (role = 'client_admin' OR (role = 'client_viewer' AND extra_permissions ? 'billing.manage'))`, [tenantId])).rows;
}

/** Checks unpaid Razorpay orders against Razorpay and expires old ones. */
export async function reconcileOrders(db: Db, razorpay: RazorpayClient | null, graceDays: number, log: Logger, now = new Date()) {
  let paid = 0, expired = 0, errors = 0;
  if (razorpay) {
    const open = (await db.tx(SYSTEM_CONTEXT, (c) => c.query(`
      SELECT id, provider_order_id, expires_at FROM billing_orders
      WHERE status = 'created' AND provider = 'razorpay' AND provider_order_id IS NOT NULL
        AND created_at < $1::timestamptz - interval '10 minutes' AND created_at > $1::timestamptz - interval '7 days'
      ORDER BY created_at LIMIT 50`, [now]))).rows;
    for (const o of open) {
      try {
        const payments = await razorpay.fetchOrderPayments(o.provider_order_id);
        const good = payments.find((p) => p.status === "captured") ?? payments.find((p) => p.status === "authorized");
        if (good) {
          const r = await settlePayment({ db, razorpay, graceDays: async () => graceDays }, o.id, good);
          if (r.outcome === "paid" && r.status === "fulfilled") { paid++; log.info({ orderId: o.id }, "order paid (found by reconciliation)"); }
        } else if (new Date(o.expires_at) <= now) {
          await db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE billing_orders SET status = 'expired' WHERE id = $1 AND status = 'created'", [o.id]));
          expired++;
        }
      } catch (err) {
        errors++;
        log.warn({ orderId: o.id, err: (err as Error).message }, "order reconciliation failed");
      }
    }
  }
  // Orders that never reached Razorpay (or Razorpay is off) just expire.
  const r = await db.tx(SYSTEM_CONTEXT, (c) => c.query(`
    UPDATE billing_orders SET status = 'expired'
    WHERE status = 'created' AND expires_at <= $1 AND (provider_order_id IS NULL OR $2::boolean = false OR created_at <= $1::timestamptz - interval '7 days')`,
    [now, !!razorpay]));
  expired += r.rowCount ?? 0;
  return { paid, expired, errors };
}
