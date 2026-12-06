/**
 * Phase 5 billing: GST quotes, Razorpay checkout (against a local HTTP stub with real HMAC
 * signatures), webhooks with idempotency, invoices, upgrades/scheduled changes, coupons,
 * reconciliation, grace → suspension, reminders, refunds, manual payments and isolation.
 */
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { queueReminders, reconcileOrders, runLifecycle } from "../src/workers/billing.js";
import { HttpRazorpay } from "../src/billing/razorpay.js";
import { financialYear, invoiceNumber, placeOfSupply, splitTax, stateCode } from "../src/billing/gst.js";
import { Agent, createSuperAdmin, createTenant, makeApp, type TestCtx } from "./helpers.js";
import { RazorpayStub } from "./razorpay-stub.js";

const KEY_ID = "rzp_test_LensmonStub01";
const KEY_SECRET = "stub_key_secret_0123456789";
const WEBHOOK_SECRET = "stub_webhook_secret_0123456789";
const sign = (data: string, secret: string) => createHmac("sha256", secret).update(data).digest("hex");

let stub: RazorpayStub;
let t: TestCtx;
let off: TestCtx; // an app with no Razorpay keys
let owner: Agent;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
let adminA: Agent, adminB: Agent, viewerA: Agent;

const sql = (q: string, p: unknown[] = []) => t.db.tx(SYSTEM_CONTEXT, (c) => c.query(q, p));
const key = () => `k-${randomUUID()}`;

async function webhook(event: string, payload: object, opts: { eventId?: string; secret?: string } = {}) {
  const body = JSON.stringify({ entity: "event", event, payload });
  return t.app.inject({
    method: "POST", url: "/api/webhooks/razorpay", payload: body,
    headers: { "content-type": "application/json", "x-razorpay-signature": sign(body, opts.secret ?? WEBHOOK_SECRET), "x-razorpay-event-id": opts.eventId ?? `evt_${randomUUID()}` },
  });
}

async function setProfile(body: Record<string, unknown>) {
  const r = await owner.put("/api/platform/billing/profile", {
    legalName: "Lensmon AI Private Limited", gstin: "29ABCDE1234F1Z5", address: "1 MG Road, Bengaluru 560001", stateCode: "29",
    email: "billing@lensmon.test", phone: "", sacCode: "998315", invoicePrefix: "LM", gstRateBp: 1800, ...body,
  });
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
}

beforeAll(async () => {
  stub = await new RazorpayStub(KEY_ID, KEY_SECRET).start();
  t = await makeApp({ env: { RAZORPAY_KEY_ID: KEY_ID, RAZORPAY_KEY_SECRET: KEY_SECRET, RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET, RAZORPAY_API_URL: stub.url } });
  off = await makeApp();
  owner = await new Agent(t.app).login(await createSuperAdmin(t.db));
  A = await createTenant(t.db, "BillA");
  B = await createTenant(t.db, "BillB");
  adminA = await new Agent(t.app).login(A.adminEmail);
  adminB = await new Agent(t.app).login(B.adminEmail);
  viewerA = await new Agent(t.app).login(A.viewerEmail);
  // Start the seller profile empty so "not set up" is tested first.
  await sql("UPDATE billing_profile SET legal_name = NULL, gstin = NULL, address = NULL, state_code = NULL, sac_code = NULL WHERE id");
  // A starts on a trial; B on a paid Starter plan (createTenant default) in Maharashtra.
  await sql(`UPDATE subscriptions SET status = 'trialing', price_paise = 0, trial_ends_at = now() + interval '5 days', current_period_end = now() + interval '5 days' WHERE tenant_id = $1`, [A.id]);
  await sql("UPDATE tenants SET gstin = '29AAACB1234C1Z9', legal_name = 'BillA Private Limited', address_line = '5 Residency Road', city = 'Bengaluru', state = 'Karnataka' WHERE id = $1", [A.id]);
  await sql("UPDATE tenants SET state = 'Maharashtra' WHERE id = $1", [B.id]);
});

afterAll(async () => {
  await t.app.close();
  await off.app.close();
  await stub.stop();
});

describe("GST helpers", () => {
  it("splits intra-state tax as CGST+SGST and inter-state as IGST", () => {
    expect(splitTax(179900, 1800, "29", "29")).toEqual({ cgst: 16191, sgst: 16191, igst: 0, tax: 32382 });
    expect(splitTax(179900, 1800, "29", "27")).toEqual({ cgst: 0, sgst: 0, igst: 32382, tax: 32382 });
    expect(splitTax(99901, 1800, "29", "29").cgst + splitTax(99901, 1800, "29", "29").sgst).toBe(Math.round(99901 * 0.18));
  });
  it("finds the place of supply from GSTIN, then state name, then the seller state", () => {
    expect(placeOfSupply({ gstin: "27AAAAA0000A1Z5", state: "Karnataka" }, "29")).toBe("27");
    expect(placeOfSupply({ state: "Tamil Nadu" }, "29")).toBe("33");
    expect(placeOfSupply({ state: "Atlantis" }, "29")).toBe("29");
    expect(stateCode("Orissa")).toBe("21");
  });
  it("numbers invoices per Indian financial year within 16 characters", () => {
    expect(financialYear(new Date("2026-03-31T19:00:00Z"))).toBe("2026-27"); // 00:30 on 1 April in India
    expect(financialYear(new Date("2026-03-31T10:00:00Z"))).toBe("2025-26");
    expect(invoiceNumber("LM", "2026-27", 42)).toBe("LM2627-00042");
    expect(invoiceNumber("ABCDEF", "2026-27", 99999).length).toBe(16);
  });
});

describe("when billing is not set up", () => {
  it("tells the client honestly that online payment is not available (no keys)", async () => {
    const admin = await new Agent(off.app).login(A.adminEmail);
    const r = await admin.get("/api/tenant/billing");
    expect(r.statusCode).toBe(200);
    expect(r.json().online).toMatchObject({ available: false });
    expect(r.json().online.reason).toMatch(/not set up/);
    const c = await admin.post("/api/tenant/billing/checkout", { planCode: "growth", billingCycle: "monthly", idempotencyKey: key() });
    expect(c.statusCode).toBe(409);
    expect(c.json().error.code).toBe("online_payment_unavailable");
  });

  it("refuses quotes until the seller invoice details are complete", async () => {
    const r = await adminA.get("/api/tenant/billing");
    expect(r.json().online.available).toBe(false);
    const q = await adminA.get("/api/tenant/billing/quote?planCode=growth&billingCycle=monthly");
    expect(q.statusCode).toBe(409);
    expect(q.json().error.code).toBe("billing_not_configured");
    const p = await owner.get("/api/platform/billing/profile");
    expect(p.json().problems.length).toBeGreaterThan(0);
  });

  it("only the Super Admin can edit the seller profile, and it is validated", async () => {
    expect((await adminA.put("/api/platform/billing/profile", { invoicePrefix: "X", gstRateBp: 0 })).statusCode).toBe(403);
    const bad = await owner.put("/api/platform/billing/profile", { invoicePrefix: "toolongprefix", gstRateBp: 1800 });
    expect(bad.statusCode).toBe(400);
    const mismatch = await setProfile({ stateCode: "27" });
    expect(mismatch.problems.join(" ")).toMatch(/state must match/);
    const ok = await setProfile({});
    expect(ok.problems).toEqual([]);
  });
});

describe("checkout with Razorpay", () => {
  let orderId: string;
  let rzpOrderId: string;
  const idem = key();

  it("blocks viewers without billing permission", async () => {
    expect((await viewerA.get("/api/tenant/billing")).statusCode).toBe(403);
    expect((await viewerA.post("/api/tenant/billing/checkout", { planCode: "growth", billingCycle: "monthly", idempotencyKey: key() })).statusCode).toBe(403);
  });

  it("quotes with intra-state GST and keeps the rest of the trial", async () => {
    const q = (await adminA.get("/api/tenant/billing/quote?planCode=growth&billingCycle=monthly")).json();
    expect(q).toMatchObject({ kind: "purchase", planPricePaise: 179900, creditPaise: 0, subtotalPaise: 179900, cgstPaise: 16191, sgstPaise: 16191, igstPaise: 0, totalPaise: 212282, placeOfSupply: "29" });
    const days = (new Date(q.periodEnd).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(33); // 5 trial days + one month
  });

  it("quotes inter-state supply with IGST", async () => {
    const q = (await adminB.get("/api/tenant/billing/quote?planCode=growth&billingCycle=monthly")).json();
    expect(q.placeOfSupply).toBe("27");
    expect(q.igstPaise).toBeGreaterThan(0);
    expect(q.cgstPaise + q.sgstPaise).toBe(0);
  });

  it("rejects plans that are custom, unknown, or not offered on that cycle", async () => {
    expect((await adminA.get("/api/tenant/billing/quote?planCode=enterprise&billingCycle=monthly")).json().error.code).toBe("custom_plan");
    expect((await adminA.get("/api/tenant/billing/quote?planCode=nope&billingCycle=monthly")).json().error.code).toBe("unknown_plan");
    expect((await adminA.get("/api/tenant/billing/quote?planCode=growth&billingCycle=quarterly")).json().error.code).toBe("cycle_unavailable");
  });

  it("creates the Razorpay order on the server for the quoted amount", async () => {
    const r = await adminA.post("/api/tenant/billing/checkout", { planCode: "growth", billingCycle: "monthly", idempotencyKey: idem });
    expect(r.statusCode, r.body).toBe(200);
    const b = r.json();
    orderId = b.orderId;
    rzpOrderId = b.checkout.order_id;
    expect(b.checkout).toMatchObject({ key: KEY_ID, amount: 212282, currency: "INR" });
    expect(stub.orders.get(rzpOrderId)).toMatchObject({ amount: 212282, receipt: orderId });
    expect(JSON.stringify(b)).not.toContain(KEY_SECRET);
  });

  it("is idempotent for a repeated key and refuses the key for a different choice", async () => {
    const again = await adminA.post("/api/tenant/billing/checkout", { planCode: "growth", billingCycle: "monthly", idempotencyKey: idem });
    expect(again.json().checkout.order_id).toBe(rzpOrderId);
    expect(stub.calls.filter((c) => c === "POST /orders").length).toBe(1);
    const other = await adminA.post("/api/tenant/billing/checkout", { planCode: "professional", billingCycle: "monthly", idempotencyKey: idem });
    expect(other.statusCode).toBe(409);
    expect(other.json().error.code).toBe("idempotency_key_reused");
  });

  it("rejects a forged Checkout signature and activates nothing", async () => {
    const p = stub.pay(rzpOrderId);
    const r = await adminA.post(`/api/tenant/billing/orders/${orderId}/verify`, { razorpayOrderId: rzpOrderId, razorpayPaymentId: p.id, razorpaySignature: "ab".repeat(32) });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("invalid_signature");
    const sub = (await sql("SELECT effective_status FROM current_subscriptions WHERE tenant_id = $1", [A.id])).rows[0];
    expect(sub.effective_status).toBe("trialing");
    stub.payments.delete(p.id);
  });

  it("activates the plan and issues a GST invoice after a verified payment", async () => {
    const p = stub.pay(rzpOrderId);
    const r = await adminA.post(`/api/tenant/billing/orders/${orderId}/verify`, { razorpayOrderId: rzpOrderId, razorpayPaymentId: p.id, razorpaySignature: sign(`${rzpOrderId}|${p.id}`, KEY_SECRET) });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().status).toBe("paid");
    const sub = (await sql("SELECT plan_code, effective_status, total_camera_limit, price_paise, grace_period_ends_at, current_period_end FROM current_subscriptions WHERE tenant_id = $1", [A.id])).rows[0];
    expect(sub).toMatchObject({ plan_code: "growth", effective_status: "active", total_camera_limit: 8 });
    expect(Number(sub.price_paise)).toBe(179900);
    expect(new Date(sub.grace_period_ends_at).getTime()).toBeGreaterThan(new Date(sub.current_period_end).getTime());

    const inv = (await adminA.get(`/api/tenant/billing/invoices/${r.json().invoiceId}`)).json();
    expect(inv.invoice).toMatchObject({ status: "paid", subtotal_paise: 179900, cgst_paise: 16191, sgst_paise: 16191, igst_paise: 0, total_paise: 212282, buyer_gstin: "29AAACB1234C1Z9", place_of_supply: "29", gst_rate_bp: 1800 });
    expect(inv.invoice.invoice_number).toMatch(/^LM\d{4}-\d{5}$/);
    expect(inv.invoice.seller).toMatchObject({ legal_name: "Lensmon AI Private Limited", gstin: "29ABCDE1234F1Z5", sac_code: "998315" });
    expect(inv.invoice.buyer.name).toBe("BillA Private Limited");
    expect(inv.payments).toHaveLength(1);
    expect(inv.payments[0]).toMatchObject({ provider: "razorpay", status: "captured", provider_payment_id: p.id, method: "upi" });
  });

  it("does nothing more when the same payment is confirmed again (callback + webhook)", async () => {
    const p = [...stub.payments.values()].find((x) => x.order_id === rzpOrderId && x.status === "captured")!;
    const again = await adminA.post(`/api/tenant/billing/orders/${orderId}/verify`, { razorpayOrderId: rzpOrderId, razorpayPaymentId: p.id, razorpaySignature: sign(`${rzpOrderId}|${p.id}`, KEY_SECRET) });
    expect(again.json().status).toBe("paid");
    const hook = await webhook("payment.captured", { payment: { entity: p } });
    expect(hook.statusCode).toBe(200);
    const counts = (await sql("SELECT (SELECT count(*) FROM payments WHERE billing_order_id = $1)::int AS p, (SELECT count(*) FROM invoices WHERE billing_order_id = $1)::int AS i", [orderId])).rows[0];
    expect(counts).toEqual({ p: 1, i: 1 });
  });

  it("does not activate when the paid amount differs from the order", async () => {
    const c = await adminB.post("/api/tenant/billing/checkout", { planCode: "starter", billingCycle: "monthly", idempotencyKey: key() });
    const { orderId: oid, checkout } = c.json();
    const p = stub.pay(checkout.order_id, { amount: 100 });
    const r = await adminB.post(`/api/tenant/billing/orders/${oid}/verify`, { razorpayOrderId: checkout.order_id, razorpayPaymentId: p.id, razorpaySignature: sign(`${checkout.order_id}|${p.id}`, KEY_SECRET) });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("amount_mismatch");
    expect((await sql("SELECT status FROM billing_orders WHERE id = $1", [oid])).rows[0].status).toBe("created");
  });

  it("captures an authorized payment for the exact amount", async () => {
    const c = await adminB.post("/api/tenant/billing/checkout", { planCode: "starter", billingCycle: "monthly", idempotencyKey: key() });
    const { orderId: oid, checkout } = c.json();
    const p = stub.pay(checkout.order_id, { status: "authorized" });
    const r = await adminB.post(`/api/tenant/billing/orders/${oid}/verify`, { razorpayOrderId: checkout.order_id, razorpayPaymentId: p.id, razorpaySignature: sign(`${checkout.order_id}|${p.id}`, KEY_SECRET) });
    expect(r.json().status).toBe("paid");
    expect(stub.calls).toContain(`POST /payments/${p.id}/capture`);
  });

  it("keeps the other client's orders and invoices private", async () => {
    expect((await adminB.get(`/api/tenant/billing/orders/${orderId}`)).statusCode).toBe(404);
    const inv = (await sql("SELECT id FROM invoices WHERE billing_order_id = $1", [orderId])).rows[0];
    expect((await adminB.get(`/api/tenant/billing/invoices/${inv.id}`)).statusCode).toBe(404);
    const list = (await adminB.get("/api/tenant/billing")).json();
    expect(list.invoices.some((i: { id: string }) => i.id === inv.id)).toBe(false);
  });

  it("reports a provider failure without creating a payable order", async () => {
    stub.failNextOrder = true;
    const r = await adminB.post("/api/tenant/billing/checkout", { planCode: "starter", billingCycle: "monthly", idempotencyKey: key() });
    expect(r.statusCode).toBe(502);
    expect(r.json().error.code).toBe("payment_provider_error");
  });
});

describe("webhooks", () => {
  it("rejects bad signatures and does not store them", async () => {
    const before = (await sql("SELECT count(*)::int AS n FROM webhook_events")).rows[0].n;
    const r = await webhook("payment.captured", { payment: { entity: { id: "pay_x", order_id: "order_x" } } }, { secret: "wrong-secret-0123456789" });
    expect(r.statusCode).toBe(400);
    expect((await sql("SELECT count(*)::int AS n FROM webhook_events")).rows[0].n).toBe(before);
  });

  it("activates from a webhook alone and ignores a repeated event id", async () => {
    const c = await adminA.post("/api/tenant/billing/checkout", { planCode: "growth", billingCycle: "monthly", idempotencyKey: key() });
    expect(c.statusCode, c.body).toBe(200);
    expect(c.json().quote.kind).toBe("renewal");
    const endBefore = new Date((await sql("SELECT current_period_end FROM current_subscriptions WHERE tenant_id = $1", [A.id])).rows[0].current_period_end);
    const p = stub.pay(c.json().checkout.order_id);
    const evt = `evt_${randomUUID()}`;
    const r1 = await webhook("payment.captured", { payment: { entity: p } }, { eventId: evt });
    expect(r1.statusCode, r1.body).toBe(200);
    const r2 = await webhook("payment.captured", { payment: { entity: p } }, { eventId: evt });
    expect(r2.json()).toMatchObject({ duplicate: true });
    const sub = (await sql("SELECT current_period_end FROM current_subscriptions WHERE tenant_id = $1", [A.id])).rows[0];
    const added = (new Date(sub.current_period_end).getTime() - endBefore.getTime()) / 86_400_000;
    expect(added).toBeGreaterThanOrEqual(28); // renewal continues from the old end
    expect(added).toBeLessThanOrEqual(31);
  });

  it("records failed payments and leaves the order payable", async () => {
    const c = await adminB.post("/api/tenant/billing/checkout", { planCode: "starter", billingCycle: "monthly", idempotencyKey: key() });
    const p = stub.pay(c.json().checkout.order_id, { status: "failed" });
    expect((await webhook("payment.failed", { payment: { entity: p } })).statusCode).toBe(200);
    const pay = (await sql("SELECT status, failure_reason FROM payments WHERE provider_payment_id = $1", [p.id])).rows[0];
    expect(pay).toMatchObject({ status: "failed", failure_reason: "Payment was declined by the bank" });
    expect((await sql("SELECT status FROM billing_orders WHERE id = $1", [c.json().orderId])).rows[0].status).toBe("created");
  });

  it("acknowledges events for orders it did not create", async () => {
    const r = await webhook("payment.captured", { payment: { entity: { id: "pay_foreign1", order_id: "order_foreign1", amount: 100, currency: "INR", status: "captured" } } });
    expect(r.statusCode).toBe(200);
  });
});

describe("plan changes and coupons", () => {
  it("credits the unused period on an upgrade", async () => {
    const q = (await adminA.get("/api/tenant/billing/quote?planCode=professional&billingCycle=monthly")).json();
    expect(q.kind).toBe("upgrade");
    expect(q.creditPaise).toBeGreaterThan(0);
    expect(q.creditPaise).toBeLessThanOrEqual(179900);
    expect(q.subtotalPaise).toBe(299900 - q.creditPaise);
  });

  it("schedules a smaller plan for the end of the period instead of charging now", async () => {
    const q = await adminA.get("/api/tenant/billing/quote?planCode=starter&billingCycle=monthly");
    expect(q.statusCode).toBe(400);
    expect(q.json().error.code).toBe("change_at_period_end");
    const s = await adminA.post("/api/tenant/billing/scheduled-change", { planCode: "starter", billingCycle: "monthly", extraCameras: 0 });
    expect(s.statusCode, s.body).toBe(200);
    expect(s.json().scheduledChange).toMatchObject({ plan_code: "starter", camera_limit: 4 });
    const blocked = await adminA.get("/api/tenant/billing/quote?planCode=professional&billingCycle=monthly");
    expect(blocked.json().error.code).toBe("scheduled_change_pending");
    expect((await adminA.del("/api/tenant/billing/scheduled-change")).statusCode).toBe(200);
  });

  it("refuses a plan smaller than the cameras in use", async () => {
    await sql("UPDATE subscriptions SET camera_limit = 100 WHERE tenant_id = $1 AND status = 'active'", [A.id]);
    const cams = [];
    for (let i = 0; i < 5; i++) {
      cams.push((await sql(`INSERT INTO cameras (tenant_id, branch_id, name, protocol) VALUES ($1, $2, $3, 'rtsp') RETURNING id`, [A.id, A.branchId, `Cam ${i}`])).rows[0].id);
    }
    const s = await adminA.post("/api/tenant/billing/scheduled-change", { planCode: "starter", billingCycle: "monthly", extraCameras: 0 });
    expect(s.json().error.code).toBe("too_many_cameras");
    await sql("DELETE FROM cameras WHERE id = ANY($1)", [cams]);
    await sql("UPDATE subscriptions SET camera_limit = 8 WHERE tenant_id = $1 AND status = 'active'", [A.id]);
  });

  it("applies a coupon once per client", async () => {
    const c = await owner.post("/api/platform/billing/coupons", { code: `WELCOME${Date.now() % 100000}`, discountType: "percent", discountValue: 10, maxRedemptions: 5 });
    expect(c.statusCode, c.body).toBe(201);
    const code = c.json().code;
    const q = (await adminB.get(`/api/tenant/billing/quote?planCode=starter&billingCycle=monthly&coupon=${code}`)).json();
    expect(q.discountPaise).toBe(9990);
    const co = await adminB.post("/api/tenant/billing/checkout", { planCode: "starter", billingCycle: "monthly", couponCode: code, idempotencyKey: key() });
    const p = stub.pay(co.json().checkout.order_id);
    expect((await webhook("order.paid", { payment: { entity: p }, order: { entity: stub.orders.get(co.json().checkout.order_id) } })).statusCode).toBe(200);
    expect((await sql("SELECT redemptions FROM coupons WHERE code = $1", [code])).rows[0].redemptions).toBe(1);
    const again = await adminB.get(`/api/tenant/billing/quote?planCode=starter&billingCycle=monthly&coupon=${code}`);
    expect(again.json().error.code).toBe("coupon_used");
    expect((await adminB.get("/api/tenant/billing/quote?planCode=starter&billingCycle=monthly&coupon=NOSUCH")).json().error.code).toBe("invalid_coupon");
  });

  it("rejects percent coupons above 100", async () => {
    expect((await owner.post("/api/platform/billing/coupons", { code: "TOOMUCH", discountType: "percent", discountValue: 150 })).statusCode).toBe(400);
  });
});

describe("worker jobs", () => {
  it("reconciliation activates a payment whose callback and webhook were lost", async () => {
    const T = await createTenant(t.db, "BillRec");
    const admin = await new Agent(t.app).login(T.adminEmail);
    const c = await admin.post("/api/tenant/billing/checkout", { planCode: "growth", billingCycle: "monthly", idempotencyKey: key() });
    expect(c.statusCode, c.body).toBe(200);
    stub.pay(c.json().checkout.order_id);
    const rzp = new HttpRazorpay(KEY_ID, KEY_SECRET, stub.url);
    const later = new Date(Date.now() + 15 * 60_000);
    const r = await reconcileOrders(t.db, rzp, 7, { info: () => {}, warn: () => {} }, later);
    expect(r.paid).toBeGreaterThanOrEqual(1);
    expect((await sql("SELECT status FROM billing_orders WHERE id = $1", [c.json().orderId])).rows[0].status).toBe("paid");
    expect((await sql("SELECT plan_code FROM current_subscriptions WHERE tenant_id = $1", [T.id])).rows[0].plan_code).toBe("growth");
  });

  it("expires unpaid orders after the checkout window", async () => {
    const T = await createTenant(t.db, "BillExp");
    const admin = await new Agent(t.app).login(T.adminEmail);
    const c = await admin.post("/api/tenant/billing/checkout", { planCode: "starter", billingCycle: "monthly", idempotencyKey: key() });
    const r = await reconcileOrders(t.db, new HttpRazorpay(KEY_ID, KEY_SECRET, stub.url), 7, { info: () => {}, warn: () => {} }, new Date(Date.now() + 25 * 3_600_000));
    expect(r.expired).toBeGreaterThanOrEqual(1);
    expect((await sql("SELECT status FROM billing_orders WHERE id = $1", [c.json().orderId])).rows[0].status).toBe("expired");
  });

  it("moves an unpaid subscription to past due (service continues), then suspends it, and emails reminders", async () => {
    const T = await createTenant(t.db, "BillLife");
    await sql("UPDATE subscriptions SET current_period_end = now() + interval '2 days' WHERE tenant_id = $1", [T.id]);
    const before = await queueReminders(t.db, "http://localhost:3000", 7);
    expect(before.reminders).toBeGreaterThanOrEqual(1);
    const mail = (await sql("SELECT subject, recipient FROM notifications WHERE tenant_id = $1 AND template = 'billing.renewal_7d'", [T.id])).rows;
    expect(mail).toHaveLength(1);
    expect(mail[0].recipient).toBe(T.adminEmail);
    expect((await queueReminders(t.db, "http://localhost:3000", 7)).reminders).toBe(0); // once per period

    await sql("UPDATE subscriptions SET current_period_end = now() - interval '1 hour', current_period_start = now() - interval '31 days' WHERE tenant_id = $1", [T.id]);
    const l1 = await runLifecycle(t.db, 7);
    expect(l1.pastDue).toBeGreaterThanOrEqual(1);
    const s1 = (await sql("SELECT status, effective_status, grace_period_ends_at FROM current_subscriptions WHERE tenant_id = $1", [T.id])).rows[0];
    expect(s1).toMatchObject({ status: "past_due", effective_status: "past_due" });
    const admin = await new Agent(t.app).login(T.adminEmail);
    expect((await admin.get("/api/tenant/ai/status")).statusCode).toBeLessThan(500);

    await queueReminders(t.db, "http://localhost:3000", 7);
    expect((await sql("SELECT count(*)::int AS n FROM notifications WHERE tenant_id = $1 AND template = 'billing.past_due'", [T.id])).rows[0].n).toBe(1);

    const l2 = await runLifecycle(t.db, 7, new Date(Date.now() + 8 * 86_400_000));
    expect(l2.suspended).toBeGreaterThanOrEqual(1);
    expect((await sql("SELECT effective_status FROM current_subscriptions WHERE tenant_id = $1", [T.id])).rows[0].effective_status).toBe("suspended");

    // Paying restores service: a new paid period starts now.
    const q = (await admin.get("/api/tenant/billing/quote?planCode=starter&billingCycle=monthly")).json();
    expect(q.kind).toBe("purchase");
  });

  it("applies a scheduled change at the period end, and expires cancelled subscriptions", async () => {
    const T = await createTenant(t.db, "BillSched");
    await sql("UPDATE subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE code = 'growth'), camera_limit = 8, price_paise = 179900 WHERE tenant_id = $1", [T.id]);
    const admin = await new Agent(t.app).login(T.adminEmail);
    expect((await admin.post("/api/tenant/billing/scheduled-change", { planCode: "starter", billingCycle: "monthly", extraCameras: 0 })).statusCode).toBe(200);
    await sql("UPDATE subscriptions SET current_period_start = now() - interval '31 days', current_period_end = now() - interval '1 minute' WHERE tenant_id = $1", [T.id]);
    await runLifecycle(t.db, 7);
    const s = (await sql("SELECT plan_code, camera_limit, status, scheduled_change FROM current_subscriptions WHERE tenant_id = $1", [T.id])).rows[0];
    expect(s).toMatchObject({ plan_code: "starter", camera_limit: 4, status: "past_due", scheduled_change: null });

    const U = await createTenant(t.db, "BillCancel");
    const ua = await new Agent(t.app).login(U.adminEmail);
    expect((await ua.post("/api/tenant/billing/cancel", { cancelAtPeriodEnd: true })).statusCode).toBe(200);
    await sql("UPDATE subscriptions SET current_period_start = now() - interval '31 days', current_period_end = now() - interval '1 minute' WHERE tenant_id = $1", [U.id]);
    await runLifecycle(t.db, 7);
    expect((await sql("SELECT status FROM subscriptions WHERE tenant_id = $1", [U.id])).rows[0].status).toBe("expired");
  });
});

describe("Super Admin billing", () => {
  it("records a manual (bank transfer) payment only for the exact quoted total", async () => {
    const T = await createTenant(t.db, "BillManual");
    await sql("UPDATE subscriptions SET status = 'expired', current_period_end = now() - interval '40 days', current_period_start = now() - interval '70 days' WHERE tenant_id = $1", [T.id]);
    const q = (await owner.get(`/api/platform/billing/tenants/${T.id}/quote?planCode=starter&billingCycle=yearly`)).json();
    expect(q.kind).toBe("purchase");
    const wrong = await owner.post(`/api/platform/billing/tenants/${T.id}/manual-payment`, { planCode: "starter", billingCycle: "yearly", method: "bank_transfer", reference: "UTR123456", amountPaise: q.totalPaise - 1 });
    expect(wrong.json().error.code).toBe("amount_mismatch");
    const ok = await owner.post(`/api/platform/billing/tenants/${T.id}/manual-payment`, { planCode: "starter", billingCycle: "yearly", method: "bank_transfer", reference: "UTR123456", amountPaise: q.totalPaise });
    expect(ok.statusCode, ok.body).toBe(200);
    const inv = (await owner.get(`/api/platform/billing/invoices/${ok.json().invoiceId}`)).json();
    expect(inv.payments[0]).toMatchObject({ provider: "manual", method: "bank_transfer", reference: "UTR123456" });
    expect((await sql("SELECT effective_status, billing_cycle FROM current_subscriptions WHERE tenant_id = $1", [T.id])).rows[0]).toMatchObject({ effective_status: "active", billing_cycle: "yearly" });
    expect((await adminA.post(`/api/platform/billing/tenants/${T.id}/manual-payment`, {})).statusCode).toBe(403);
  });

  it("refunds part of a Razorpay payment", async () => {
    const pay = (await sql("SELECT id, amount_paise FROM payments WHERE tenant_id = $1 AND provider = 'razorpay' AND status = 'captured' ORDER BY created_at LIMIT 1", [A.id])).rows[0];
    const r = await owner.post(`/api/platform/billing/payments/${pay.id}/refund`, { amountPaise: 10000, reason: "Goodwill credit" });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().status).toBe("processed");
    expect((await sql("SELECT status, refunded_paise FROM payments WHERE id = $1", [pay.id])).rows[0]).toEqual({ status: "partially_refunded", refunded_paise: 10000 });
    const tooBig = await owner.post(`/api/platform/billing/payments/${pay.id}/refund`, { amountPaise: Number(pay.amount_paise), reason: "Too much" });
    expect(tooBig.json().error.code).toBe("refund_too_large");
  });

  it("shows orders, invoices, webhooks and the online status", async () => {
    const o = (await owner.get("/api/platform/billing/overview")).json();
    expect(o.online).toMatchObject({ available: true, mode: "test", webhookSecretSet: true });
    expect((await owner.get("/api/platform/billing/orders")).json().orders.length).toBeGreaterThan(0);
    expect((await owner.get("/api/platform/billing/invoices")).json().invoices.length).toBeGreaterThan(0);
    expect((await owner.get("/api/platform/billing/webhooks")).json().events.length).toBeGreaterThan(0);
    expect((await adminA.get("/api/platform/billing/overview")).statusCode).toBe(403);
  });

  it("clients cannot write billing rows directly, even with a bug in a route", async () => {
    await expect(t.db.tx({ tenantId: A.id, userId: A.adminId, isPlatformAdmin: false }, (c) =>
      c.query("UPDATE billing_orders SET status = 'paid' WHERE tenant_id = $1", [A.id]))).resolves.toMatchObject({ rowCount: 0 });
    await expect(t.db.tx({ tenantId: A.id, userId: A.adminId, isPlatformAdmin: false }, (c) =>
      c.query("SELECT * FROM coupons"))).resolves.toMatchObject({ rowCount: 0 });
  });
});
