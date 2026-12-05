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
| `cameras.test.ts` | Camera CRUD, plan limit (incl. concurrent adds), inactive subscription, SSRF refusal, credentials never returned, AAD binding, viewer grants, playback tokens, gateway hook (read/publish/API/deny-by-default, revoked grant, suspended tenant), Edge enrolment/config/health/revoke, tenant isolation for cameras and Edge devices |
| `probe.test.ts` | Digest auth known answers, SDP + H.264 SPS parsing, vendor templates, RTSP URL parsing; probing the lab simulator (needs `MEDIAMTX_BIN`) |
| `health-worker.test.ts` | Status rules (unstable → offline, auth failed, error, flapping), silent Edge devices, gateway reconciliation, pruning |
| `security-units.test.ts` | Credential vault (round trip, AAD binding, tamper detection, key rotation), SSRF guard (private/reserved ranges, DNS tricks, ports), Argon2id + policy, billing period maths |

Latest result: **116 / 116 passing** (with `MEDIAMTX_BIN` set; without it 5 lab tests are skipped).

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

## Camera browser test (`e2e/cameras.cjs`, Playwright)
Needs the camera lab running (gateway, worker, Edge agent, simulator; see
`operations/deployment.md`). It checks that the cameras list shows the lab camera online, that the sub-stream
**actually plays over WebRTC** in the grid (frames advancing), and that the full-quality stream starts on demand. It also covers the health page, the wizard
refusing a private address, Edge enrolment and revocation, a viewer blocked without a grant, the viewer able to watch
once granted, and access removed again.

```bash
E2E_DEMO_PASSWORD=… node e2e/cameras.cjs
```

Latest result: **11 / 11 passing**. Screenshots in `docs/screenshots/phase3` carry a "Lab test" label
because the video is a test pattern.

## Manual test checklist (before each release)
- [ ] Sign in/out as each role; session expires after idle timeout
- [ ] Password reset email arrives (real provider) and link works once
- [ ] Client A admin cannot see Client B anywhere in the UI
- [ ] Suspend a client → its open browser tabs return to sign-in
- [ ] Plan price change appears on /pricing; existing subscriptions unchanged
- [ ] Mobile: navigation drawer, tables scroll horizontally

## Not yet tested
Real cameras and NVRs from each vendor (blocked on owner hardware), WebRTC over the public internet
with TURN, Docker image builds, AI events, cooldown, duplicate suppression, alerts, Razorpay success/failure/duplicate
webhook/expiry/renewal/cancellation, and load tests. These are listed with their phases in
`docs/03-roadmap.md`.
