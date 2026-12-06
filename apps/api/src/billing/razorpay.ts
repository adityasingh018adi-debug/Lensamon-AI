/**
 * Razorpay Orders API client and signature checks.
 *
 * Only the server talks to Razorpay: it creates the order (so the amount cannot be changed in the
 * browser), checks the Checkout signature, then re-reads the payment from Razorpay before
 * anything is activated. Webhooks are verified against the raw request body.
 * https://razorpay.com/docs/api/orders/  https://razorpay.com/docs/webhooks/
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type RzpOrder = { id: string; amount: number; currency: string; status: string; receipt?: string | null };
export type RzpPayment = {
  id: string; order_id: string | null; amount: number; currency: string;
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
  method?: string | null; captured?: boolean; amount_refunded?: number;
  error_code?: string | null; error_description?: string | null; created_at?: number;
};
export type RzpRefund = { id: string; payment_id: string; amount: number; status: "pending" | "processed" | "failed" };

export interface RazorpayClient {
  readonly keyId: string;
  createOrder(input: { amount: number; currency: string; receipt: string; notes: Record<string, string> }): Promise<RzpOrder>;
  fetchPayment(paymentId: string): Promise<RzpPayment>;
  capturePayment(paymentId: string, amount: number, currency: string): Promise<RzpPayment>;
  fetchOrderPayments(orderId: string): Promise<RzpPayment[]>;
  refund(paymentId: string, amount: number, notes: Record<string, string>): Promise<RzpRefund>;
}

export class RazorpayError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

const ID = /^[A-Za-z0-9_]{6,64}$/;
function safeId(id: string): string {
  if (!ID.test(id)) throw new RazorpayError("Invalid Razorpay id", 400, "invalid_id");
  return id;
}

export class HttpRazorpay implements RazorpayClient {
  private auth: string;
  constructor(readonly keyId: string, keySecret: string, private baseUrl = "https://api.razorpay.com/v1", private timeoutMs = 15_000) {
    this.auth = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { authorization: this.auth, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; description?: string } } | null)?.error;
      throw new RazorpayError(err?.description ?? `Razorpay returned HTTP ${res.status}`, res.status, err?.code);
    }
    return json as T;
  }

  createOrder(input: { amount: number; currency: string; receipt: string; notes: Record<string, string> }) {
    return this.call<RzpOrder>("POST", "/orders", input);
  }
  fetchPayment(paymentId: string) {
    return this.call<RzpPayment>("GET", `/payments/${safeId(paymentId)}`);
  }
  capturePayment(paymentId: string, amount: number, currency: string) {
    return this.call<RzpPayment>("POST", `/payments/${safeId(paymentId)}/capture`, { amount, currency });
  }
  async fetchOrderPayments(orderId: string) {
    return (await this.call<{ items: RzpPayment[] }>("GET", `/orders/${safeId(orderId)}/payments`)).items ?? [];
  }
  refund(paymentId: string, amount: number, notes: Record<string, string>) {
    return this.call<RzpRefund>("POST", `/payments/${safeId(paymentId)}/refund`, { amount, notes });
  }
}

function hmacHex(secret: string, data: string | Buffer): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

function equalHex(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || !/^[0-9a-f]+$/i.test(a)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** Checkout success handler signature: HMAC-SHA256(order_id + "|" + payment_id, key_secret). */
export function verifyPaymentSignature(orderId: string, paymentId: string, signature: string, keySecret: string): boolean {
  return equalHex(hmacHex(keySecret, `${orderId}|${paymentId}`), signature);
}

/** Webhook signature: HMAC-SHA256(raw body, webhook secret), sent as X-Razorpay-Signature. */
export function verifyWebhookSignature(rawBody: string | Buffer, signature: string, webhookSecret: string): boolean {
  return equalHex(hmacHex(webhookSecret, rawBody), signature);
}

