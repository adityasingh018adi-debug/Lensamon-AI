# Billing (Phase 5)

Lensmon AI sells prepaid plans in Indian Rupees with GST. Clients pay online through **Razorpay
Orders + Checkout**, or the Super Admin records a payment received another way (bank transfer,
UPI to the company account, cheque). Either way, the same code activates the plan and issues a GST
invoice.

Plans **do not renew automatically**. Clients get reminder emails, and pay each period with
one click. Auto-debit (Razorpay Subscriptions / UPI AutoPay e-mandates) is not built; see
"Not built" below.

## 1. What the client sees

**Subscription & billing** (Client Admins, and Viewers given the billing permission) shows:
- the current plan and the camera usage;
- plan cards for each cycle;
- extra cameras and a coupon box;
- a live quote with the GST split, then **Pay**, which opens Razorpay Checkout (UPI, cards, net banking);
- billing details (legal name, GSTIN, address, state);
- invoices you can print or save as PDF, and the payment history.

If online payment is not set up, the page says so in plain words and tells the client to contact
Lensmon AI. Nothing is faked. Online payment is not set up when either of these is true:
- the Razorpay keys are missing;
- the seller's invoice details are incomplete.

| Choice | When | Starts | Charged now |
|---|---|---|---|
| **New subscription** | No paid period is running: none, trial, expired or suspended | Today. During a trial, the paid period runs from the trial's end, so no trial days are lost | Full price |
| **Renewal** | Same plan, cycle and cameras; or any plan once the paid period has ended (grace period) | Where the current period ends | Full price |
| **Upgrade** | Higher monthly value on the same or a longer cycle, while a period is running | Today | Full price minus credit for the unused days of the current period |
| **Smaller plan, fewer extra cameras, shorter cycle** | While a period is running | **Scheduled** for the end of the period (no payment now). The client then renews at the new price | — |

More rules:
- A plan cannot be chosen if the client already uses more cameras than it allows.
- Enterprise (custom) plans are not sold online.
- **End at period end** stops the reminders. The subscription then ends on its end date with no grace period.

## 2. Lifecycle (billing worker, every minute)

```
trialing ──(trial ends)──────────────────────────────▶ expired
active ──(period ends, not cancelled)──▶ past_due ──(grace ends)──▶ suspended
active ──(period ends, cancelled)────────────────────▶ expired
past_due / suspended / expired ──(payment)───────────▶ active
```

- **past_due (grace period).** Lasts `billing.grace_period_days` (Platform settings, default 7).
  - Live view and AI alerts **keep working**.
  - Clients cannot add cameras.
  - Each paid period stores `grace_period_ends_at`, so the status is correct even if the worker is down.
- **suspended.** Live view and AI stop. Cameras, settings and history are kept. Paying restores
  service at once; the new period starts today.
- **Scheduled changes.** These apply when the period ends: the plan and limits switch, and the subscription goes
  `past_due` until the client renews at the new price.
- **Reminder emails.** Each is sent once per period, to Client Admins and to viewers with the billing permission:
  - `billing.renewal_reminder_days` before the end (default 7), and 1 day before;
  - 3 days before a trial ends;
  - on past due, on suspension and on expiry.

  They go through the email queue with retries.
- **Reconciliation.** Every 5 minutes, unpaid Razorpay orders older than 10 minutes are checked
  against Razorpay. This activates a payment even if both the browser callback and the webhook were
  lost. Orders unpaid after `billing.checkout_expiry_hours` (default 24) expire.

## 3. Payment flow and why it is safe

1. **Quote and order (server).** `POST /api/tenant/billing/checkout` prices the choice on the
   server and stores a `billing_orders` row with the exact amounts. It then creates the Razorpay
   order for that amount. The browser never sends a price.
   - **Idempotency.** The browser sends an `idempotencyKey`. A repeated click returns the same
     order; reusing the key for another choice is refused (409).
2. **Checkout (browser).** Razorpay Checkout collects the payment. Lensmon AI never sees card,
   bank or UPI details.
3. **Confirmation, three independent paths.** All of them call one function that locks the order
   row and fulfils it exactly once:
   - **Browser callback** (`/orders/:id/verify`):
     - the `order_id|payment_id` HMAC-SHA256 signature must match, using the key secret (compared in constant time);
     - the payment is then **re-read from Razorpay**;
     - an `authorized` payment is captured for the exact amount.
   - **Webhook** (`/api/webhooks/razorpay`):
     - HMAC-SHA256 of the **raw body** with the webhook secret (`X-Razorpay-Signature`);
     - stored once per `X-Razorpay-Event-Id` in `webhook_events`, so repeats are ignored;
     - invalid signatures are rejected and **not stored**, so a forged event can never reserve a real event id;
     - if processing fails, the API returns 500 and Razorpay retries.
   - **Reconciliation** (worker), as above.
4. **Fulfilment** (one transaction):
   - the amount must equal the order total, or nothing is activated;
   - records the payment;
   - starts or extends the subscription;
   - issues the invoice and counts the coupon use.

   A second successful payment on an already-paid order is recorded and flagged for refund.
   It is never applied twice.

Only `id, order_id, amount, currency, status, method, error_*` of a Razorpay payment are stored.
No card, VPA, bank account or contact details are kept.

Client routes cannot write billing tables, even with a bug: RLS allows tenants to read, and only
platform context to write (migrations 0008, 0010).

## 4. GST invoices

- **Seller details.** Set in Super Admin → Billing → Set-up: legal name, GSTIN, address, state,
  SAC code, invoice prefix and GST rate. Each invoice **copies** them when it is issued, together
  with the buyer's details, so later edits never change a past invoice.
- **No GSTIN.** If the seller has no GSTIN, no GST is charged and the document says "Invoice"
  instead of "Tax invoice".
- **Tax.** 18% by default (`gst_rate_bp = 1800`):
  - CGST + SGST (half each) when the place of supply is the seller's state;
  - otherwise IGST.

  Tax is rounded to the paise on the taxable value.
- **Place of supply.** The buyer's GSTIN state code; else the state in their billing address; else
  (unknown) the seller's state.
- **Numbers.** Gap-free per Indian financial year, at most 16 characters: `LM2627-00001`. A locked
  counter row in `invoice_series` hands out each number inside the paying transaction, so a failed
  payment never uses up a number.
- **Contents.** Invoices are issued as *paid* when the money arrives. They list the plan line
  and the extra-cameras line with the SAC, then credit, discount, taxable value, tax lines and
  total, and the payment reference.
- **PDF.** The page prints cleanly; "Print / Save as PDF" uses the browser. No server-side PDF
  file is generated yet.

**Before going live, have an accountant confirm:**
- the SAC code (the lab used 998315 only as an example);
- the GST rate;
- the invoice format;
- whether e-invoicing (IRN) applies to your turnover. It is **not** built.

## 5. Coupons

The Super Admin creates coupons:
- a percentage (1–100%) or a fixed amount in rupees;
- optional expiry, maximum uses and plan list;
- "once per client" (the default).

Discounts apply before GST and are shown on the invoice. A coupon is counted when the payment
succeeds. Two clients paying at the same moment could take a limited coupon one use over its
limit. This is accepted, because the money has already been taken.

## 6. Super Admin tools

- **Billing page:**
  - online status (off / test / live);
  - seller details;
  - orders;
  - invoices;
  - coupons;
  - webhook events (received, processed, error).
- **Payments page:**
  - every attempt, including failed ones with the bank's reason;
  - **Refund** (full or partial) through Razorpay. The subscription is not changed automatically.
    **A GST credit note is not generated**; issue one from your accounts.
- **Client page → Record payment.** Records a payment received outside Razorpay:
  - choose the plan, cycle and extra cameras, and enter the UTR or cheque reference;
  - the amount must equal the quoted total, including GST;
  - the plan is applied and a GST invoice is issued.
- **Manual assignment.** Assign or extend a subscription as before (Phase 2), for agreed contracts.

## 7. Setting up Razorpay (owner)

1. Create a Razorpay account and finish KYC. Start in **Test mode**.
2. Dashboard → Account & Settings → API Keys: generate a key. Set `RAZORPAY_KEY_ID` and
   `RAZORPAY_KEY_SECRET` on the **API and the worker**.
3. Dashboard → Webhooks:
   - add `https://<your domain>/api/webhooks/razorpay` with a strong secret, and set it as `RAZORPAY_WEBHOOK_SECRET`;
   - select the events `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid` and `refund.processed`.
4. Optional: turn on automatic capture. Lensmon AI also captures authorized payments itself.
5. Super Admin → Billing → Set-up: enter the seller details. The page shows what is missing.
6. Pay for a plan with a Razorpay test card or UPI test ID, then check:
   - the invoice;
   - the webhook (Billing → Webhooks);
   - a refund.
7. Switch to live keys (`rzp_live_…`) and a live webhook. The app shows "Test mode" until you do.

## 8. Tests

- **`apps/api/test/billing.test.ts` (36 tests).** These run against a local HTTP stand-in for the
  Razorpay API (`test/razorpay-stub.ts`, tests only), with real HMAC signatures. They cover:
  - GST maths, place of supply and invoice numbering;
  - honest "not set up" states;
  - server-side orders, idempotency, forged signatures, amount mismatch and capturing authorized payments;
  - webhook-only activation, duplicate and forged webhooks, failed payments;
  - tenant isolation;
  - upgrades with credit, scheduled downgrades, the camera-count check, coupons;
  - reconciliation, order expiry, past due → suspended, reminders, scheduled change and cancellation;
  - manual payments, refunds, RLS write lock.
- **`e2e/billing.cjs` (11 steps, browser).** Runs against the lab stack with the same stand-in. Only
  Razorpay's hosted Checkout script is replaced by a fake that "pays" through the stand-in; the
  rest is the real flow. Screenshots: `docs/screenshots/phase5/`.
- **Not tested against real Razorpay.** That needs the owner's test keys (section 7).

## 9. Not built (honest list)

- Auto-debit renewals (Razorpay Subscriptions / UPI AutoPay mandates).
- GST credit notes for refunds; e-invoicing (IRN/QR); server-side PDF files.
- Self-service sign-up with immediate payment. Trials are still created by the Super Admin.
- Proration on downgrades. These are scheduled for the period end instead.
- Currencies other than INR.
