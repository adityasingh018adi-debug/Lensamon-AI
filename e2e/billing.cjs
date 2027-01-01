const { chromium } = require("playwright");
const { createHmac, randomUUID } = require("node:crypto");
/**
 * Browser test of Phase 5 billing against a LAB stack: API + worker + web, with the API pointed at the
 * Razorpay TEST stub (apps/api/test/lab-razorpay.ts) instead of Razorpay. No real money moves.
 *
 * Razorpay's hosted Checkout cannot be used with stub keys, so this test replaces checkout.js with a
 * tiny fake that asks the stub to "pay" the order and returns the signed result to our page, exactly
 * as Checkout's success handler does. Everything after that (signature check, re-reading the payment,
 * activation, invoice) is the real code path.
 *
 *   E2E_DEMO_PASSWORD=… E2E_OWNER_EMAIL=… E2E_OWNER_PASSWORD=… E2E_OWNER_TOTP_SECRET=… E2E_WEBHOOK_SECRET=… node e2e/billing.cjs
 */
const path = require("node:path");
const fs = require("node:fs");
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const API = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
const STUB = process.env.E2E_RAZORPAY_STUB ?? "http://127.0.0.1:4999";
const OUT = process.env.E2E_SCREENSHOT_DIR ?? path.join(__dirname, "..", "docs", "screenshots", "phase5");
const { E2E_DEMO_PASSWORD: DEMO_PASSWORD, E2E_OWNER_EMAIL: OWNER, E2E_OWNER_PASSWORD: OWNER_PW, E2E_WEBHOOK_SECRET: WEBHOOK_SECRET } = process.env;
if (!DEMO_PASSWORD || !OWNER || !OWNER_PW || !WEBHOOK_SECRET) { console.error("Set E2E_DEMO_PASSWORD, E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD, E2E_WEBHOOK_SECRET"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const pages = new Set();
const step = async (name, fn) => { try { await fn(); results.push(["PASS", name]); } catch (e) {
  results.push(["FAIL", name, e.message.split("\n").slice(0, 2).join(" | ")]);
  let i = 0; for (const p of pages) await p.screenshot({ path: path.join(OUT, `fail-${results.length}-${i++}.png`) }).catch(() => {}); } };

const twoFactor = require("./lib/two-factor.cjs");
/** The owner (Super Admin) must use two-factor sign-in: E2E_OWNER_TOTP_SECRET is its key. */
const login = (page, email, pw, landing) => twoFactor.login(page, BASE, email, pw, landing, email === OWNER ? process.env.E2E_OWNER_TOTP_SECRET : undefined);
const tag = (page, t) => page.evaluate((t) => {
  document.getElementById("e2e-tag")?.remove();
  const d = document.createElement("div"); d.id = "e2e-tag"; d.textContent = t;
  Object.assign(d.style, { position: "fixed", right: "12px", bottom: "12px", zIndex: 9999, padding: "4px 8px", font: "600 11px system-ui", color: "#111", background: "#fbb315", borderRadius: "4px" });
  document.body.appendChild(d);
}, t);

const FAKE_CHECKOUT = `
  window.Razorpay = function (o) { this.o = o; this.h = {}; };
  window.Razorpay.prototype.on = function (e, f) { this.h[e] = f; };
  window.Razorpay.prototype.open = async function () {
    window.__e2eCheckoutOpened = this.o;
    const r = await window.__e2ePay(this.o.order_id);
    this.o.handler({ razorpay_payment_id: r.payment.id, razorpay_order_id: this.o.order_id, razorpay_signature: r.signature });
  };`;

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  let lastPayment = null;
  const newPage = async (ctx) => {
    ctx.setDefaultTimeout(15000);
    const p = await ctx.newPage(); pages.add(p);
    p.on("console", (m) => m.type() === "error" && !/status of 4\d\d/.test(m.text()) && errors.push(`${p.url()} :: ${m.text()}`));
    p.on("pageerror", (e) => errors.push(`${p.url()} :: ${e.message}`));
    p.on("response", (r) => { if (r.url().includes("/api/") && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
    return p;
  };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await ctx.route("https://checkout.razorpay.com/v1/checkout.js", (route) => route.fulfill({ contentType: "application/javascript", body: FAKE_CHECKOUT }));
  await ctx.exposeFunction("__e2ePay", async (orderId) => {
    const r = await fetch(`${STUB}/__test/pay`, { method: "POST", body: JSON.stringify({ order_id: orderId }) });
    lastPayment = await r.json();
    return lastPayment;
  });
  const owner = await newPage(ctx);
  const clientCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await clientCtx.route("https://checkout.razorpay.com/v1/checkout.js", (route) => route.fulfill({ contentType: "application/javascript", body: FAKE_CHECKOUT }));
  await clientCtx.exposeFunction("__e2ePay", async (orderId) => {
    const r = await fetch(`${STUB}/__test/pay`, { method: "POST", body: JSON.stringify({ order_id: orderId }) });
    lastPayment = await r.json();
    return lastPayment;
  });
  const client = await newPage(clientCtx);
  const coupon = `LAB${Date.now() % 100000}`;
  let invoiceNumber = null;

  await step("client sees an honest 'not set up' message before seller details exist", async () => {
    await login(client, "admin@sunrise.demo", DEMO_PASSWORD, "/app");
    await client.getByRole("link", { name: "Subscription & billing" }).click();
    await client.getByText("Online payment is not set up yet").first().waitFor();
    await client.getByText("Razorpay test mode").waitFor();
    await tag(client, "Lab · Razorpay test stub"); await client.screenshot({ path: `${OUT}/01-client-not-set-up.png` });
  });

  await step("Super Admin sees billing is off and fills the seller invoice details", async () => {
    await login(owner, OWNER, OWNER_PW, "/admin");
    await owner.getByRole("link", { name: "Billing" }).click();
    await owner.getByText("Not collecting payments").waitFor();
    await owner.getByLabel("Legal name").fill("Lensmon AI Lab Private Limited");
    await owner.getByLabel("GSTIN").fill("29ABCDE1234F1Z5");
    await owner.getByLabel("Registered address").fill("1 Lab Road, Bengaluru 560001");
    await owner.getByLabel("State").selectOption("29");
    await owner.getByLabel("SAC code").fill("998315");
    await owner.getByLabel("Billing email").fill("billing@lensmon.test");
    await owner.getByRole("button", { name: "Save seller details" }).click();
    await owner.getByText("Saved. New invoices will use these details.").waitFor();
    await owner.reload(); await owner.getByText("Test mode").waitFor();
    await tag(owner, "Lab · Razorpay test stub"); await owner.screenshot({ path: `${OUT}/02-admin-billing-setup.png` });
  });

  await step("Super Admin creates a 10% coupon", async () => {
    await owner.getByRole("tab", { name: "Coupons" }).click();
    await owner.getByLabel("Code").fill(coupon);
    await owner.getByLabel("Description").fill("Lab test coupon");
    await owner.getByRole("button", { name: "Create coupon" }).click();
    await owner.getByText(`Coupon ${coupon} created.`).waitFor();
    await owner.screenshot({ path: `${OUT}/03-admin-coupons.png` });
  });

  await step("client picks a plan and sees a GST quote with the coupon applied", async () => {
    await client.reload();
    await client.getByText("Choose a plan").or(client.getByText("Renew or change plan")).first().waitFor();
    await client.locator("button[aria-pressed]", { hasText: "Current" }).click();
    await client.getByText(/^Total$/).waitFor();
    await client.getByLabel("Coupon code").fill(coupon);
    await client.getByRole("button", { name: "Apply" }).click();
    await client.getByText(`Coupon ${coupon}`).waitFor();
    if (!(await client.getByText(/CGST 9%|IGST 18%/).first().isVisible())) throw new Error("no GST line in the quote");
    await client.getByRole("button", { name: /^Pay ₹/ }).scrollIntoViewIfNeeded();
    await tag(client, "Lab · Razorpay test stub"); await client.screenshot({ path: `${OUT}/04-client-quote.png` });
  });

  await step("client pays through Checkout; the API verifies it and activates the plan", async () => {
    await client.getByRole("button", { name: /^Pay ₹/ }).click();
    await client.getByText("Payment received. Your subscription is updated").waitFor({ timeout: 20000 });
    const opened = await client.evaluate(() => window.__e2eCheckoutOpened);
    if (!opened?.key?.startsWith("rzp_test_") || !opened.order_id?.startsWith("order_")) throw new Error("Checkout was not opened with a server-created order");
    await client.getByText("Active").first().waitFor();
    await client.screenshot({ path: `${OUT}/05-client-paid.png`, fullPage: true });
  });

  await step("client opens the printable GST invoice", async () => {
    const link = client.locator('a[href^="/app/subscription/invoices/"]').first();
    invoiceNumber = (await link.textContent()).trim();
    await link.click();
    await client.getByText("Tax invoice").waitFor();
    await client.getByText("GSTIN: 29ABCDE1234F1Z5").waitFor();
    await client.getByText(invoiceNumber).waitFor();
    await client.getByText(/Paid ₹[\d,.]+ on .* via Razorpay/).waitFor();
    await client.getByRole("button", { name: "Print / Save as PDF" }).waitFor();
    await client.screenshot({ path: `${OUT}/06-invoice.png`, fullPage: true });
    await client.emulateMedia({ media: "print" });
    await client.screenshot({ path: `${OUT}/07-invoice-print.png`, fullPage: true });
    await client.emulateMedia({ media: "screen" });
  });

  await step("a repeated signed webhook for the same payment changes nothing", async () => {
    const body = JSON.stringify({ entity: "event", event: "payment.captured", payload: { payment: { entity: lastPayment.payment } } });
    const sig = createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex");
    const evt = `evt_${randomUUID()}`;
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${API}/api/webhooks/razorpay`, { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": sig, "x-razorpay-event-id": evt }, body });
      if (r.status !== 200) throw new Error(`webhook ${r.status}`);
    }
    const bad = await fetch(`${API}/api/webhooks/razorpay`, { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": "00".repeat(32) }, body });
    if (bad.status !== 400) throw new Error(`forged webhook got ${bad.status}`);
    await client.goto(`${BASE}/app/subscription`);
    await client.getByText("Invoices").first().waitFor();
    const n = await client.locator("a", { hasText: invoiceNumber }).count();
    if (n !== 1) throw new Error(`expected one invoice ${invoiceNumber}, saw ${n}`);
  });

  await step("Super Admin sees the payment, refunds part of it, and finds the invoice and webhook", async () => {
    await owner.getByRole("link", { name: "Payments" }).click();
    await owner.getByText(lastPayment.payment.id).waitFor();
    await owner.getByRole("row", { name: new RegExp(lastPayment.payment.id) }).getByRole("button", { name: "Refund" }).click();
    await owner.getByLabel(/Amount/).fill("100");
    await owner.getByLabel("Reason").fill("Lab goodwill credit");
    await owner.getByRole("button", { name: /^Refund ₹/ }).click();
    await owner.getByText(/Refund processed/).waitFor();
    await owner.getByText("Partially Refunded").first().waitFor();
    await owner.screenshot({ path: `${OUT}/08-admin-payments-refund.png` });
    await owner.getByRole("link", { name: "Billing" }).click();
    await owner.getByRole("tab", { name: "Invoices" }).click();
    await owner.getByText(invoiceNumber).waitFor();
    await owner.getByRole("tab", { name: "Webhooks" }).click();
    await owner.getByText("payment.captured").first().waitFor();
    await owner.screenshot({ path: `${OUT}/09-admin-webhooks.png` });
  });

  await step("Super Admin records a bank transfer for another client and an invoice is issued", async () => {
    await owner.getByRole("link", { name: "Clients" }).click();
    await owner.getByRole("link", { name: /Northstar/ }).first().click();
    await owner.getByRole("button", { name: "Record payment" }).click();
    await owner.getByLabel("Plan").selectOption("starter");
    await owner.getByLabel("Billing cycle").selectOption("yearly");
    await owner.getByText("Amount that must have been received").waitFor();
    await owner.getByLabel(/Reference/).fill("UTR-LAB-0001");
    await owner.screenshot({ path: `${OUT}/10-admin-record-payment.png` });
    await owner.getByRole("button", { name: /^Record ₹/ }).click();
    await owner.getByRole("dialog").waitFor({ state: "detached" });
    await owner.getByText(/Payment recorded by Lensmon AI: bank_transfer, ref\. UTR-LAB-0001/).first().waitFor();
  });

  await step("a viewer cannot reach billing", async () => {
    const vctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const v = await newPage(vctx);
    await login(v, "viewer@sunrise.demo", DEMO_PASSWORD, "/app");
    if (await v.getByRole("link", { name: "Subscription & billing" }).count()) throw new Error("viewer sees the billing link");
    const r = await v.request.get(`${BASE}/api/tenant/billing`);
    if (r.status() !== 403) throw new Error(`viewer got ${r.status()}`);
    await vctx.close();
  });

  await step("subscription page works on a phone", async () => {
    const m = await browser.newContext({ ...require("playwright").devices["iPhone 13"] });
    const p = await newPage(m);
    await login(p, "admin@sunrise.demo", DEMO_PASSWORD, "/app");
    await p.goto(`${BASE}/app/subscription`);
    await p.getByText("Current plan").waitFor();
    await p.screenshot({ path: `${OUT}/11-mobile-subscription.png`, fullPage: true });
    await m.close();
  });

  await browser.close();
  for (const r of results) console.log(r.join("  "));
  if (errors.length) { console.log("\nBrowser/API errors:"); for (const e of errors) console.log("  " + e); }
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed || errors.length ? 1 : 0);
})();
