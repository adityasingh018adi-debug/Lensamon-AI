# Lensmon AI — API Reference (v0.2, Phase 2)

Base path `/api`. JSON in and out. The web app reaches the API same-origin through the Next.js
`/api` proxy.

**Authentication.** `POST /api/auth/login` sets an `HttpOnly; SameSite=Lax` session cookie
(`__Host-lm_session` in production) and returns a `csrfToken`.
**CSRF.** Every `POST/PUT/PATCH/DELETE` made with a session must send the header
`x-csrf-token: <csrfToken>` (also returned by `GET /api/auth/me`). Cross-origin `Origin`
headers are rejected.
**Errors.** `{ "error": { "code": "…", "message": "…", "details"?: … } }` with status codes
400 (validation), 401, 403, 404, 409 (duplicate), 429 (rate limit or lockout) and 500.
**Money** is integer paise (₹1 = 100). **Tenant** always comes from the session, never from
the request.

## Public
| Method | Path | Notes |
|---|---|---|
| GET | `/health` | `{status, checks:{database, redis}}`; 503 when degraded |
| GET | `/public/plans` | Active public plans |
| POST | `/public/demo-requests` | `{fullName, company, email, phone?, cameraCount?, message?}` (5/hour/IP) |

## Auth (`/auth`)
| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/login` | `{email, password}` | 10/min/IP; account locks after N failures (setting) |
| POST | `/logout` | | Revokes the session server-side |
| GET | `/me` | | User, permissions, tenant, subscription summary, csrfToken |
| POST | `/forgot-password` | `{email}` | Always 202; emails a 30-minute link |
| POST | `/reset-password` | `{token, password}` | Revokes all sessions |
| POST | `/accept-invite` | `{token, password}` | Activates an invited user |
| POST | `/change-password` | `{currentPassword, newPassword}` | Signs out other sessions |

## Super Admin (`/platform`, role `super_admin`)
| Method | Path | Purpose |
|---|---|---|
| GET | `/overview` | Clients, subscriptions, MRR/ARR, cameras, AI events, payments, usage, renewals, activity |
| GET | `/tenants?search&status&page&pageSize` | status: all, active, suspended, trialing, expired, deleted |
| POST | `/tenants` | Create client + invited admin + subscription. Returns `invitation.link` only if email is not configured |
| GET | `/tenants/:id` | Detail: tenant, current subscription, history, users, usage, payments |
| PATCH | `/tenants/:id` | Edit company fields, internal notes |
| POST | `/tenants/:id/suspend` | `{reason}`; revokes all client sessions |
| POST | `/tenants/:id/activate` | |
| POST | `/tenants/:id/delete` | `{confirmSlug}`; soft delete with restore window |
| POST | `/tenants/:id/restore` | Restores as *suspended* for review |
| POST | `/tenants/:id/invitations` | `{userId}` to resend, or `{fullName, email}` to invite another admin |
| PUT | `/tenants/:id/subscription` | Assign/replace: `{planCode, billingCycle, mode: trial or active, trialDays?, cameraLimit?, extraCameras?, pricePaise?, periodStart?, periodEnd?, notes?}` |
| PATCH | `/tenants/:id/subscription` | `{extendDays?, periodEnd?, cameraLimit?, extraCameras?, status?, notes?}` |
| GET/POST | `/plans` | List / create plan |
| PATCH | `/plans/:id` | Edit prices, limits, features, visibility |
| GET | `/settings` · PUT `/settings/:key` `{value}` | Platform settings |
| GET | `/audit-logs?tenantId&limit` | |
| GET | `/demo-requests` · PATCH `/demo-requests/:id` `{status}` | |
| GET | `/payments` | (populated from Phase 5) |

## Client (`/tenant`, roles `client_admin` / `client_viewer`)
| Method | Path | Permission |
|---|---|---|
| GET | `/overview` | cameras.view (viewers: granted cameras only) |
| GET | `/profile` · PATCH `/profile` | any · company.manage |
| GET | `/branches` · POST · PATCH `/:id` · DELETE `/:id` | any · branches.manage |
| GET | `/users` · POST · PATCH `/:id` · DELETE `/:id` · POST `/:id/resend-invite` | users.manage |
| GET | `/subscription` | billing.manage |
| GET | `/audit-logs` | audit.view |

Viewer extra permissions a Client Admin may grant: `alerts.manage`, `cameras.manage`,
`billing.manage`, `support.manage`.
