# Lensmon AI — Testing

## Automated API tests (`apps/api/test`, Vitest)
These run against a **real PostgreSQL** database (`lensmon_test`), which is rebuilt from the
migrations on every run, so the suite also checks that migrations apply cleanly from empty.

```bash
pnpm test
```

| Suite | Covers |
|---|---|
| `auth.test.ts` | Login, cookie flags, generic errors, lockout, IP rate limit, logout revocation, idle expiry, disabled users, CSRF token, cross-origin rejection, password reset (one-time, revokes sessions, weak password), no account enumeration, change password, full invitation flow |
| `tenant-isolation.test.ts` | Client A vs B through the API (list, update, delete, re-invite by ID, body-smuggled tenant IDs, dashboard counts, Super Admin routes); viewer restrictions and explicit grants; **database-level RLS** as the runtime role across 20 tenant tables, closed-by-default with no context, cross-tenant inserts, lifecycle trigger, composite FKs, append-only audit, no context leak from the login function |
| `platform.test.ts` | Client creation (paid/trial pricing, missing prices, custom plans, duplicate email rollback), extend & limits, suspend/activate, delete with confirmation & restore, plan editing → public pricing, settings, overview MRR/ARR, audit trail, last-admin protection, viewer invitation, demo requests, health |
| `security-units.test.ts` | Credential vault (round trip, AAD binding, tamper detection, key rotation), SSRF guard (private/reserved ranges, DNS tricks, ports), Argon2id + policy, billing period maths |

Latest result: **68 / 68 passing**.

## Browser smoke test (`e2e/smoke.cjs`, Playwright)
Drives the real UI against a running stack: public site, pricing from the API, demo request,
login redirect, Super Admin creating a client and extending its subscription, invitation
acceptance, client admin adding branches and inviting a viewer with a permission, honest
empty dashboards, viewer restrictions, suspension signing users out, and mobile layout.

```bash
E2E_ADMIN_EMAIL=… E2E_ADMIN_PASSWORD=… E2E_DEMO_PASSWORD=… node e2e/smoke.cjs
```

Requires the `playwright` package with Chromium, plus `pnpm seed` in demo mode. Latest result:
**18 / 18 passing**.

## Manual test checklist (before each release)
- [ ] Sign in/out as each role; session expires after idle timeout
- [ ] Password reset email arrives (real provider) and link works once
- [ ] Client A admin cannot see Client B anywhere in the UI
- [ ] Suspend a client → its open browser tabs return to sign-in
- [ ] Plan price change appears on /pricing; existing subscriptions unchanged
- [ ] Mobile: navigation drawer, tables scroll horizontally

## Not yet tested (later phases)
Camera connection (success, auth failure, offline, interruption, invalid URL, unsupported),
AI events, cooldown, duplicate suppression, alerts, Razorpay success/failure/duplicate
webhook/expiry/renewal/cancellation, and load tests. These are listed with their phases in
`docs/03-roadmap.md`.
