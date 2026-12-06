/**
 * Local stand-in for the Razorpay Orders API, used ONLY by tests. It speaks the same HTTP shapes
 * the real API returns for the calls Lensmon AI makes, checks Basic auth, and lets a test decide
 * what happens to a payment. The production code talks to it over real HTTP via HttpRazorpay.
 */
import { createServer, type Server } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { RzpPayment } from "../src/billing/razorpay.js";

type Order = { id: string; entity: "order"; amount: number; currency: string; receipt: string; notes: Record<string, string>; status: string };

export class RazorpayStub {
  orders = new Map<string, Order>();
  payments = new Map<string, RzpPayment>();
  refunds: { id: string; payment_id: string; amount: number; status: string }[] = [];
  calls: string[] = [];
  failNextOrder = false;
  private server: Server | null = null;
  url = "";

  constructor(private keyId: string, private keySecret: string) {}

  async start(port = 0) {
    this.server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const send = (code: number, obj: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
        // Test-only control: the browser test's fake Checkout asks the stub to "pay" an order and sign it like Checkout would.
        if (req.method === "POST" && req.url === "/__test/pay") {
          const j = JSON.parse(body || "{}");
          if (!this.orders.has(j.order_id)) return send(404, { error: "unknown order" });
          const p = this.pay(j.order_id, { status: j.status });
          return send(200, { payment: p, signature: createHmac("sha256", this.keySecret).update(`${j.order_id}|${p.id}`).digest("hex") });
        }
        const expected = "Basic " + Buffer.from(`${this.keyId}:${this.keySecret}`).toString("base64");
        if (req.headers.authorization !== expected) return send(401, { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } });
        const path = (req.url ?? "").replace(/^\/v1/, "");
        this.calls.push(`${req.method} ${path}`);
        const json = body ? JSON.parse(body) : {};
        let m: RegExpMatchArray | null;
        if (req.method === "POST" && path === "/orders") {
          if (this.failNextOrder) { this.failNextOrder = false; return send(500, { error: { code: "SERVER_ERROR", description: "Stub failure" } }); }
          const o: Order = { id: `order_${randomBytes(7).toString("hex")}`, entity: "order", amount: json.amount, currency: json.currency, receipt: json.receipt, notes: json.notes, status: "created" };
          this.orders.set(o.id, o);
          return send(200, o);
        }
        if (req.method === "GET" && (m = path.match(/^\/orders\/([^/]+)\/payments$/))) {
          return send(200, { entity: "collection", count: 0, items: [...this.payments.values()].filter((p) => p.order_id === m![1]) });
        }
        if (req.method === "GET" && (m = path.match(/^\/payments\/([^/]+)$/))) {
          const p = this.payments.get(m[1]!);
          return p ? send(200, p) : send(400, { error: { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" } });
        }
        if (req.method === "POST" && (m = path.match(/^\/payments\/([^/]+)\/capture$/))) {
          const p = this.payments.get(m[1]!);
          if (!p || p.status !== "authorized" || p.amount !== json.amount) return send(400, { error: { code: "BAD_REQUEST_ERROR", description: "Cannot capture" } });
          p.status = "captured"; p.captured = true;
          return send(200, p);
        }
        if (req.method === "POST" && (m = path.match(/^\/payments\/([^/]+)\/refund$/))) {
          const p = this.payments.get(m[1]!);
          if (!p || p.status !== "captured") return send(400, { error: { code: "BAD_REQUEST_ERROR", description: "Cannot refund" } });
          p.amount_refunded = (p.amount_refunded ?? 0) + json.amount;
          const r = { id: `rfnd_${randomBytes(7).toString("hex")}`, payment_id: p.id, amount: json.amount, status: "processed" };
          this.refunds.push(r);
          return send(200, r);
        }
        send(404, { error: { code: "BAD_REQUEST_ERROR", description: "Not found" } });
      });
    });
    await new Promise<void>((r) => this.server!.listen(port, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
    return this;
  }

  async stop() { await new Promise<void>((r) => this.server?.close(() => r())); }

  /** Simulates the customer paying in Checkout. */
  pay(orderId: string, opts: { status?: RzpPayment["status"]; amount?: number; method?: string } = {}): RzpPayment {
    const o = this.orders.get(orderId)!;
    const p: RzpPayment = {
      id: `pay_${randomBytes(7).toString("hex")}`, order_id: orderId, amount: opts.amount ?? o.amount, currency: o.currency,
      status: opts.status ?? "captured", method: opts.method ?? "upi", captured: (opts.status ?? "captured") === "captured", amount_refunded: 0,
      error_code: opts.status === "failed" ? "BAD_REQUEST_ERROR" : null,
      error_description: opts.status === "failed" ? "Payment was declined by the bank" : null, created_at: Math.floor(Date.now() / 1000),
    };
    this.payments.set(p.id, p);
    if (p.status === "captured") o.status = "paid";
    return p;
  }
}
