# Lensmon AI — Security and privacy (Phase 7)

This file covers what Phase 7 added: two-factor sign-in, browser hardening, privacy controls,
the penetration-style test suite, dependency audits and the legal drafts. The full list of
controls is in [`security-checklist.md`](security-checklist.md).

> **External review recommended.** Everything below was built and tested by the development
> team. Before launch, an independent penetration test and a lawyer's review of the drafts in
> [`legal/`](legal/) are still needed.

## 1. Two-factor sign-in (TOTP)

* Standard authenticator apps (RFC 6238): SHA-1, 6 digits, 30-second step, ±1 step tolerance.
* **A code cannot be reused.** The last accepted step is stored (`totp_last_step`) and updated
  with compare-and-set, so a code works once, even under concurrent requests.
* **The secret is encrypted at rest** with the same AES-256-GCM vault as camera passwords,
  bound to the user (`totp:<userId>` AAD). It is shown once, during set-up. The QR code is drawn
  in the browser, so the secret never goes to a third-party QR service.
* **Recovery codes.** You get 10 single-use codes, stored only as SHA-256 hashes. Each one signs
  you in once, and generating new codes invalidates the old ones.
* **Sign-in flow.** After a correct password, `/api/auth/login` returns `{ mfaRequired, challenge }`
  instead of a session.
  * The challenge is random, stored hashed, and lasts 5 minutes with at most 5 attempts.
  * `/api/auth/login/2fa` exchanges challenge + code for a session.
  * Wrong codes count towards the normal account lockout.
* **Policy.**
  * Platform setting `security.require_2fa_super_admin` (default **on**) applies to Super Admins.
  * Each company has its own switch, *Require two-factor sign-in for everyone* (Client Admin,
    *Privacy & security*). An admin can only turn it on after enabling 2FA on their own account.
  * When the policy applies and an account has no 2FA, its session is **restricted**: only
    `/api/auth/me`, `/api/auth/logout`, `/api/auth/2fa*` and `/api/public/*` work. Everything else
    returns `403 mfa_setup_required`, and the web app shows the set-up screen.
* **Lost phone.**
  * A Client Admin can reset a user's 2FA, but not their own.
  * A Super Admin can reset any client user's 2FA.
  * The owner's own account is reset from the server with
    `pnpm --filter @lensmon/api reset-2fa <email>` (`reset-2fa:prod` in production).
  * Every reset signs the user out everywhere, is written to the audit log and emails the user.
* Turning 2FA on revokes your other sessions. Turning it off needs your password and a code, and
  is refused when policy requires 2FA.

### One owner, and a code for each sensitive action

* **One platform owner.** The `platform_owner` table can hold one row. Only that account can create a
  client; any other Super Admin gets `403 owner_only`. No API route changes the owner. The
  `create-super-admin` command refuses a second Super Admin; with `--replace` it hands over and switches
  every other Super Admin account off.
* **A fresh code.** Creating or deleting a client, inviting a Client Admin, changing a company's owner,
  resetting a user's 2FA, refunds, and the `security.*` and `audit.*` settings need a new authenticator
  code (`x-otp` header) even when signed in. A code works once. Wrong codes count towards the account
  lock, are audited (`auth.action_code_failed`) and appear on the Security page.
* **Security page** (`/admin/security`): failed and successful sign-ins with IP and reason, locked
  accounts, Super Admin accounts, and what is weak.
* **Where you are signed in** (Settings, every user): your devices, with sign out for one or all others.
* **Emails** for a sign-in from a new device, a changed password, and a new client.
* The sign-in lock and session settings have safe limits, so they cannot be switched off by mistake.

## 2. Browser hardening

* **Content-Security-Policy** (`apps/web/proxy.ts`) uses a fresh nonce on every page request:
  * `script-src 'self' 'nonce-…' 'strict-dynamic'` plus Razorpay checkout. There is no
    `unsafe-inline` for scripts.
  * `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`.
  * `upgrade-insecure-requests` behind HTTPS.
  * `style-src` keeps `'unsafe-inline'`, because React style attributes need it. Style
    injection is far less dangerous than script injection, which the nonce blocks.
  * `CSP_CONNECT_EXTRA` lists the media gateway's WebRTC origin (`.env.example`).
  * Because the nonce is per request, every page is rendered dynamically (`connection()` in the
    root layout).
* **Other headers** (`next.config.ts`):
  * HSTS for 2 years with includeSubDomains (browsers apply it only over HTTPS).
  * `X-Frame-Options: DENY` and `nosniff`.
  * Referrer-Policy and Permissions-Policy: camera and geolocation off; microphone only for this site
    (voice commands, after the person taps the microphone and allows it); payment only for Razorpay.
  * COOP `same-origin-allow-popups`, so UPI / 3-D Secure pop-ups still work.
  * DNS prefetch off and no `X-Powered-By`.
  * The API keeps Helmet.
* The e2e suite (`e2e/security.cjs`) checks that every page sends a nonce policy, that Next.js
  scripts carry the nonce and the app hydrates, and that no CSP violation is reported.

## 3. Privacy controls

### Data export

* **Company export.** `GET /api/tenant/privacy/export` needs `company.manage` and is limited to
  3 per hour. It returns a ZIP with one JSON file per table and a README.
  * The ZIP holds: company, branches, users, cameras and streams, Edge devices, AI rules and zones,
    alerts, AI events, notifications, daily statistics and usage, support tickets, billing records
    and the audit log.
  * Secret columns are always removed: password hashes, encrypted camera credentials, TOTP
    secrets, token hashes and recovery codes. Tests check this.
* **Personal export.** `GET /api/auth/my-data` lets any user download their own data, limited to
  5 per hour. It covers their account, sessions, notifications, the actions they took and the
  support messages they wrote.
* Both are audited, sent with `cache-control: no-store`, and capped at 100 000 rows per file.

### Deletion

* **Company deletion request.** The Client Admin types the exact company name on
  *Privacy & security*. This opens an urgent support ticket for Lensmon staff, who confirm with
  the customer before acting. Nothing is deleted from that button alone.
* **Tenant purge.** When staff delete a company, it gets a `purge_after` date. The hourly
  `privacy` job then removes its operational data: cameras, rules, alerts, evidence, users,
  sessions and support data.
  * These records are **kept** to meet tax and audit duties: subscriptions, billing orders,
    invoices, payments, coupon redemptions, billing reminders and the audit log.
  * `tenants.purged_at` records when the purge ran.
* **User anonymisation.** Users deleted more than `privacy.deleted_user_anonymise_days` days ago
  (default 30) have their name, email and phone replaced. The row stays so the audit history
  still makes sense.

### Retention (hourly `privacy` job, Super Admin → *Data retention*)

All periods are platform settings, and each one has a lower limit enforced in the database.

| Data | Setting | Default | Minimum |
|---|---|---|---|
| Read notifications | `privacy.notification_retention_days` | 180 days | 30 |
| Login attempts | `privacy.login_attempt_retention_days` | 90 days | 30 |
| Deleted users (anonymised after) | `privacy.deleted_user_anonymise_days` | 30 days | 1 |
| Audit log | `audit.retention_days` | 730 days | 365 |
| Expired sessions, reset tokens, 2FA challenges | — | removed once expired | — |
| Evidence snapshots / raw AI events | `evidence.*`, `ai.event_retention_days` (Phase 4) | | |

The audit log and login attempts stay append-only for the runtime role. Old rows are pruned
only through `prune_audit_logs()` and `prune_login_attempts()`. These are `SECURITY DEFINER`
functions that refuse to go below the minimums.

## 4. Penetration-style tenant isolation suite

`apps/api/test/pentest.test.ts` builds its target list from the API's own route table
(`app.routeInventory`), so a new route is tested automatically. It checks that:

* every route is classified (public, session, machine), so nothing is missed;
* with no session, every protected route answers 401;
* client users get 403 on every platform route, and Super Admins get 403 on every client route;
* a browser session cannot open machine routes (Edge, AI, media hook, webhooks);
* every state-changing route refuses a missing CSRF token and a foreign `Origin`;
* company B's admin, using company A's ids on every client route, never succeeds or sees A's
  data;
* a viewer cannot change company data or reach a camera that was not granted to them;
* SQL-injection and junk input in query strings and path parameters never cause a server error
  or leak internals.

The 2FA-restricted session (only set-up routes allowed) is covered in `security.test.ts`.

One finding was fixed: `DELETE /cameras/:id/favourite` answered 200 for another company's
camera. It changed nothing, but it now returns 404.

## 5. Dependency audits

* CI (`.github/workflows/ci.yml`) runs on every push, every pull request and weekly. It does:
  * typecheck, the API tests against Postgres 16 and the web build;
  * `pnpm audit --prod`;
  * the AI service tests and `pip-audit`.
* At the end of Phase 7, `pnpm audit --prod` showed no known vulnerabilities.
* `pip-audit` flagged Starlette advisories. FastAPI was upgraded from 0.123.10 to 0.165.2
  (Starlette 1.7.0), and pip-audit is now clean.

## 6. Legal drafts (need a lawyer)

The drafts are in [`legal/`](legal/):

* the privacy policy;
* the terms of service;
* a data processing agreement, because customers are the Data Fiduciaries for their camera
  footage and Lensmon AI is their processor;
* a CCTV surveillance policy template customers can adapt, with signage wording.

The public `/privacy` and `/terms` pages follow these drafts and carry a *draft, pending legal
review* banner. [`legal/README.md`](legal/README.md) lists the open questions for counsel under
the Digital Personal Data Protection Act 2023 and its Rules. **None of these documents is legal
advice.**
