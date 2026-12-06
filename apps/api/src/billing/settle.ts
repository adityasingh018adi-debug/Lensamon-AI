/**
 * Turns a Razorpay payment into an outcome for one of our orders. Shared by the Checkout callback,
 * the webhook and the reconciliation worker, so all three behave the same and none can activate a
 * subscription twice (fulfilOrder locks the order row).
 */
import type pg from "pg";
import type { Db } from "../db.js";
import { SYSTEM_CONTEXT } from "../db.js";
import type { RazorpayClient, RzpPayment } from "./razorpay.js";
import { fulfilOrder, type FulfilResult, type OrderRow } from "./service.js";

export type SettleDeps = { db: Db; razorpay: RazorpayClient; graceDays: () => Promise<number> };
export type SettleOutcome =
  | ({ outcome: "paid" } & FulfilResult)
  | { outcome: "failed"; reason: string }
  | { outcome: "pending"; status: string };

/** Only what support needs; no card, bank-account, VPA or contact details are stored. */
export function trimPayment(p: RzpPayment): Record<string, unknown> {
  return { id: p.id, order_id: p.order_id, amount: p.amount, currency: p.currency, status: p.status, method: p.method ?? null,
    error_code: p.error_code ?? null, error_description: p.error_description ?? null, created_at: p.created_at ?? null };
}

export async function recordFailedPayment(c: pg.PoolClient, order: OrderRow, p: RzpPayment): Promise<void> {
  await c.query(
    `INSERT INTO payments (tenant_id, billing_order_id, provider, provider_order_id, provider_payment_id, amount_paise, currency, status, method, failure_reason, raw)
     VALUES ($1, $2, 'razorpay', $3, $4, $5, $6, 'failed', $7, $8, $9)
     ON CONFLICT (provider_payment_id) DO UPDATE SET status = 'failed', failure_reason = EXCLUDED.failure_reason, raw = EXCLUDED.raw
       WHERE payments.status IN ('created', 'authorized', 'failed')`,
    [order.tenant_id, order.id, order.provider_order_id, p.id, p.amount, p.currency, p.method ?? null,
     (p.error_description ?? p.error_code ?? "Payment failed").slice(0, 300), trimPayment(p)]);
}

export async function settlePayment(deps: SettleDeps, orderId: string, payment: RzpPayment): Promise<SettleOutcome> {
  const order = (await deps.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT * FROM billing_orders WHERE id = $1", [orderId]))).rows[0] as OrderRow | undefined;
  if (!order) throw new Error("order not found");
  if (!order.provider_order_id || payment.order_id !== order.provider_order_id) throw new Error("payment does not belong to this order");

  let p = payment;
  if (p.status === "authorized") {
    // Accounts without automatic capture: capture the exact order amount.
    if (p.amount !== Number(order.total_paise)) throw new Error(`authorized amount ${p.amount} does not match order total ${order.total_paise}`);
    p = await deps.razorpay.capturePayment(p.id, p.amount, p.currency);
  }
  if (p.status === "captured" || p.status === "refunded") {
    const grace = await deps.graceDays();
    const r = await deps.db.tx(SYSTEM_CONTEXT, (c) => fulfilOrder(c, order.id, {
      provider: "razorpay", providerPaymentId: p.id, amountPaise: p.amount, currency: p.currency, method: p.method ?? null, raw: trimPayment(p),
    }, grace));
    return { outcome: "paid", ...r };
  }
  if (p.status === "failed") {
    await deps.db.tx(SYSTEM_CONTEXT, (c) => recordFailedPayment(c, order, p));
    return { outcome: "failed", reason: p.error_description ?? "The payment failed." };
  }
  return { outcome: "pending", status: p.status };
}
