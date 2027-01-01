# Super Admin Manual

The Super Admin console (`/admin`) is your private area as platform owner. Only accounts created
with the `create-super-admin` command can open it.

There is **one** Super Admin, the platform owner, and only the owner can create clients. Creating or deleting
a client, inviting an administrator and other sensitive steps ask for a new code from your authenticator app.
To move the owner to another email, run `create-super-admin.js --replace` on the server. See **Security** in
the menu for failed sign-ins, and **Audit log** to search every change.

## Menu
Six entries. Pages that belong together are tabs at the top: **Clients** (clients, demo requests), **Billing**
(payments, plans & pricing, invoices & set-up, reports), **Security** (security, audit log, data retention) and
**Settings** (settings, AI modules, system status). Search (Ctrl K) finds every page.

## Overview
Live figures from the database: clients, active/trial/expired subscriptions, **MRR** (monthly
value of active paid subscriptions) and **ARR** (MRR × 12), cameras online/offline, AI events,
payments, storage, renewals due in 14 days, the largest clients, platform health and recent activity.

## Onboarding a client
1. **Clients → New client.** Enter the company, the administrator's name and email, and a subscription:
   - *Free trial*: length defaults to the plan's trial days.
   - *Paid / arranged*: choose the billing cycle; the price defaults to the plan's list price, or enter an agreed price. Payments made outside Razorpay are recorded with **Record payment** on the client's page (see Billing).
   - Camera limit defaults to the plan; Enterprise requires one.
2. The administrator receives an invitation email. **If email is not configured**, the console shows a one-time link: send it securely. It expires in 7 days and can be resent from the client page.

## Managing a client (Clients → client name)
- **Edit**: company details, GSTIN, and internal notes (never visible to the client).
- **Renew** (also in the Clients list): same plan and camera limit for 1 month, 3 months or 1 year. Days still left are kept; an ended plan starts again today. It records no payment; for money received use **Record payment**.
- **Change plan**: closes the current subscription and starts a new one (history kept).
- **Extend / limits**: add days, change the base camera limit or add extra cameras.
- **Suspend**: requires a reason; signs all the client's users out immediately. **Activate** reverses it.
- **Delete**: type the client ID to confirm. The client is hidden and signed out, and can be **restored** during the restore window (restored clients come back suspended so you can review them first).
- **Invite admin / Resend invite** for the client's administrators.

## Plans & pricing
Edit names, camera limits, monthly/quarterly/yearly prices, extra-camera price, features, trial
length and visibility. Changes affect new subscriptions and the public pricing page; existing
subscriptions keep their agreed price. A blank quarterly price means quarterly isn't offered.

## Demo requests
Leads from the website's *Request a demo* and *Start a trial* forms. Update the status as you
follow up, then create the client.

## Platform settings
Trial length, grace period, data retention after expiry, restore window, session timeouts, lockout
rules and evidence retention. Changes apply within 30 seconds. AI-related settings:
- **Alert grouping window** (`alerts.grouping_window_minutes`, default 30): new detections join the
  open alert unless it has been quiet this long.
- **AI event retention** (`ai.event_retention_days`, default 90): raw detections are deleted after
  this. Alerts are kept.
- **Snapshot retention** (`evidence.default_snapshot_retention_days`): how long evidence snapshots are kept.

**Security and privacy** (Phase 7):
- **Require 2FA for Super Admins** (`security.require_2fa_super_admin`, default on). Keep this on.
- **Retention periods**:
  - read notifications: 180 days;
  - login attempts: 90 days;
  - deleted users anonymised after 30 days;
  - audit log: 730 days, never below 365.

## Two-factor sign-in and privacy
- **Your own 2FA.** Settings → *Two-factor sign-in*. You set it up at first sign-in, because
  platform administrators must use it. Save the recovery codes somewhere offline.
- **Lost your phone and your recovery codes?** On the server, run
  `pnpm --filter @lensmon/api reset-2fa:prod <your email>`. You set 2FA up again at your next
  sign-in.
- **A client user lost their phone.** Clients → company → Users → *Reset 2FA*. This signs them
  out and emails them. Their own Client Admin can also do it.
- **Data retention** (`/admin/privacy`) shows:
  - deleted companies waiting to be purged, and when;
  - companies already purged;
  - expired subscriptions due for review.

  The hourly privacy job purges a company's operational data after its restore window. It keeps
  invoices, payments and the audit log for tax and audit duties.
- **Deletion requests** from clients arrive as urgent *Account* support tickets. Confirm with the
  customer before deleting the company in Clients.

## AI features in plans
Which AI rules a client can use comes from the plan's feature list (Plans & pricing):

| Feature | Rule types it allows |
|---|---|
| `ai_person_detection` | person |
| `ai_vehicle_detection` | vehicle |
| `ai_intrusion` | intrusion, area check (keep clear / cleanliness) |
| `ai_loitering` | loitering |
| `ai_tamper` | tamper and view blocked |
| `email_alerts` | email on alert rules |
| `everything_in_business`, `custom_ai_rules` or `ai_all` | all of the above |

Removing a feature stops those rules within a minute. The rules are kept, marked "Not in plan".

**Platform health** on the Overview shows whether the AI service is reachable. "Not set up" means
`AI_SERVICE_TOKEN` is not configured; see `operations/deployment.md`.

## Billing (see `docs/billing.md`)
- **Billing → Invoices & set-up → Set-up.** Enter the seller details printed on invoices: legal name, GSTIN, address,
  state, SAC code, invoice prefix and GST rate. Online payment stays off until these are complete
  *and* the Razorpay keys are configured. Have your accountant confirm the SAC code and the rate.
- **Billing → Invoices & set-up → Orders / Invoices / Webhooks.** Every checkout, every issued invoice, and every
  verified Razorpay event with its result.
- **Billing → Invoices & set-up → Coupons.** A percentage or fixed discount (before GST), with an optional expiry,
  maximum uses and once-per-client rule. Turn coupons off at any time.
- **Payments.** All attempts, including failed ones with the bank's reason.
  - **Refund** sends money back through Razorpay. It does not change the subscription, and does
    not create a GST credit note; issue one from your accounts.
  - A red banner on the Billing page means a client paid twice for one order; refund the
    duplicate.
- **Client → Record payment.** For a bank transfer, UPI to your account or a cheque.
  - Choose the plan, cycle and extra cameras, and enter the UTR or cheque number.
  - The amount shown (including GST) must be what you received.
  - The plan is applied and a GST invoice is issued, as for an online payment.
- **Grace period and reminders.** Settings → `billing.grace_period_days`,
  `billing.renewal_reminder_days`, `billing.checkout_expiry_hours`.

## Reports (see `docs/reports.md`)
**Reports** shows, for a period:
- money received (net of refunds) and failed payments;
- clients and their subscription state;
- support response times;
- a per-client table of cameras, AI usage, alerts, emails, storage, money received and open tickets.

Download it as PDF, Excel or CSV. Amounts include GST; use invoices, not this report, for accounts.

## Support tickets
- **Queue.** Tickets waiting on Lensmon AI are listed first, then by priority. Filter by status,
  assignee, or search by subject, client or `#number`.
- **On a ticket:**
  - **Reply to client** (emailed), then wait on the client, mark resolved, or keep open;
  - **Internal note** (never shown to the client);
  - set the assignee, priority and status.
- **Emails.** New tickets and client replies are emailed to the assignee, or to every Super Admin
  when nobody is assigned.

## Audit log
Every sign-in and administrative action, with actor, client and IP. Entries cannot be edited or deleted.
