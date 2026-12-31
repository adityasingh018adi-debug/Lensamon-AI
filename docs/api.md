# Lensmon AI — API Reference (v0.7, Phase 7)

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
| GET | `/health` | `{status, checks:{database, redis, media_gateway, ai_service, object_storage, email}}`; each check is `ok`, `down`, `not_configured` or `unknown`; 503 when degraded |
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
| POST | `/login/2fa` | `{challenge, code}` | Second step when `/login` answered `{mfaRequired:true, challenge}`; `code` is a 6-digit app code or a recovery code. Challenge: 5 min, 5 attempts. No CSRF token needed |
| GET | `/2fa` | | `{enabled, enabledAt, setupPending, required, recoveryCodesLeft}` |
| POST | `/2fa/setup` | `{password}` | Returns `{secret, otpauthUri}` (pending until enabled) |
| POST | `/2fa/enable` | `{code}` | Returns `{recoveryCodes}` once; signs out other sessions |
| POST | `/2fa/disable` | `{password, code}` | 403 when policy requires 2FA |
| POST | `/2fa/recovery-codes` | `{password, code}` | New set of 10; old ones stop working |
| GET | `/my-data` | | ZIP of the caller's own data (5/hour) |

`/me` also returns `security: {totpEnabled, mfaRequired, mfaSetupRequired}`. While `mfaSetupRequired` is true, every other route answers **403 `mfa_setup_required`**, except `/auth/me`, `/auth/logout`, `/auth/2fa*` and `/public/*`.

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
| GET | `/payments` | All payment attempts (Razorpay incl. failed, and manual) with invoice links |
| GET | `/ai-modules` | Add-on AI modules (PPE, hand hygiene): status, model, evaluation report, customer rule count; active candidate models |
| PATCH | `/ai-modules/:code` | `{status: "released", modelId, evaluationReport}` needs an active model of the module's task (400 `bad_model`); `{status: "planned"}` withdraws it (existing rules are kept but no longer sent to the AI service). Audited |
| GET | `/system` | System status (Phase 8): release, dependency checks, applied vs latest migration, database size and largest tables, evidence count and size, background queues with last run and backlog, whether monitoring and error reporting are configured. No customer names |

### Security and privacy (Phase 7)
| Method | Path | Purpose |
|---|---|---|
| POST | `/platform/tenants/:id/users/:userId/2fa/reset` | Reset a client user's 2FA; signs them out, emails them, audited |
| GET | `/platform/privacy/retention` | Deleted companies waiting to be purged, recent purges, and expired subscriptions due for review |

### Reports and support (`/platform/reports`, `/platform/support`, role `super_admin`)
| Method | Path | Purpose |
|---|---|---|
| GET | `/reports/summary?from&to` | Revenue (net of refunds), clients, support figures, per-client usage table |
| GET | `/reports/export?format=pdf\|xlsx\|csv&from&to` | Platform report file; audited |
| GET | `/support/staff` | Active Super Admins (assignees) |
| GET | `/support/tickets?status&assigned=any\|me\|unassigned&tenantId&q&page` | Queue (waiting on staff first, then priority) and counts |
| GET | `/support/tickets/:id` | Ticket, client and plan, all messages including internal notes |
| POST | `/support/tickets/:id/messages` | `{body, internal?, status?: open\|pending\|resolved}`; replies email the client; notes do not change status |
| PATCH | `/support/tickets/:id` | `{status?, priority?, assignedTo?: Super Admin id or null}` |

### Billing (`/platform/billing`, role `super_admin`; see `docs/billing.md`)
| Method | Path | Purpose |
|---|---|---|
| GET | `/overview` | Online status (off/test/live and why), paid orders 30 d, open checkouts, webhook health, duplicate payments to refund |
| GET · PUT | `/profile` | Seller invoice details `{legalName, gstin, address, stateCode, email, phone, sacCode, invoicePrefix, gstRateBp}`; returns what is still missing |
| GET | `/orders` · `/invoices?tenantId` · `/invoices/:id` · `/webhooks` | Lists and invoice detail |
| GET · POST | `/coupons` | `{code, description, discountType: percent or fixed, discountValue (percent or paise), validFrom?, validUntil?, maxRedemptions?, applicablePlans[], oncePerTenant}` |
| PATCH | `/coupons/:id` | `{isActive?, validUntil?, maxRedemptions?, description?}` |
| GET | `/tenants/:id/quote?planCode&billingCycle&extraCameras&coupon` | Price a choice for a client |
| POST | `/tenants/:id/manual-payment` | `{planCode, billingCycle, extraCameras, couponCode?, method, reference, amountPaise}`. `amountPaise` must equal the quoted total; applies the plan and issues the invoice |
| POST | `/payments/:id/refund` | `{amountPaise, reason}`, Razorpay payments only |

## Client (`/tenant`, roles `client_admin` / `client_viewer`)
| Method | Path | Permission |
|---|---|---|
| GET | `/overview` | cameras.view (viewers: granted cameras only) |
| GET | `/profile` · PATCH `/profile` | any · company.manage |
| GET | `/branches` · POST · PATCH `/:id` · DELETE `/:id` | any · branches.manage |
| GET | `/users` · POST · PATCH `/:id` · DELETE `/:id` · POST `/:id/resend-invite` | users.manage |
| GET | `/subscription` | billing.manage (summary; the billing page uses `/billing`) |
| GET | `/audit-logs` | audit.view |

### Security and privacy (`/tenant`, Phase 7)
| Method | Path | Permission | Purpose |
|---|---|---|---|
| PUT | `/security` | `company.manage` | `{require2fa}`; the caller must have 2FA on; returns `usersWithout2fa` |
| POST | `/users/:id/2fa/reset` | `users.manage` | Reset another user's 2FA (not your own) |
| GET | `/privacy` | `company.manage` | Retention periods, export and deletion status |
| GET | `/privacy/export` | `company.manage` | Company data ZIP (3/hour), secrets removed |
| POST | `/privacy/deletion-request` | `company.manage` | `{confirmName, reason?}` (name must match, ignoring case; 3/hour); opens an urgent ticket for staff |

### Billing (`/tenant/billing`, permission `billing.manage`)
| Method | Path | Purpose |
|---|---|---|
| GET | `/` | Current plan (status, grace end, scheduled change), plans, cameras in use, invoices, payments, recent orders, billing details, `online: {available, reason, mode}` |
| GET | `/quote?planCode&billingCycle&extraCameras&coupon` | `{kind: purchase, renewal or upgrade, plan/extras price, credit, discount, subtotal, cgst/sgst/igst, total, periodStart/End}`; 400 `change_at_period_end` for smaller choices; 409 `billing_not_configured` / `scheduled_change_pending` |
| POST | `/checkout` | `{planCode, billingCycle, extraCameras, couponCode?, idempotencyKey}` → `{orderId, quote, checkout}` (options for Razorpay Checkout). 409 `online_payment_unavailable` when not set up |
| POST | `/orders/:id/verify` | `{razorpayOrderId, razorpayPaymentId, razorpaySignature}` → `{status: paid, failed or pending, invoiceId?}` |
| GET | `/orders/:id` | Order status and invoice id |
| POST · DELETE | `/scheduled-change` | Schedule a smaller plan / fewer cameras / shorter cycle for the period end, or cancel it |
| POST | `/cancel` | `{cancelAtPeriodEnd}` |
| PATCH | `/details` | `{legalName, gstin, addressLine, city, state, pincode}` |
| GET | `/invoices/:id` | Invoice (with seller/buyer copies) and its payments |

### Reports (`/tenant/reports`, permission `reports.view`; see `docs/reports.md`)
Query on every call: `from`, `to` (YYYY-MM-DD, India days, at most 366, default last 30), optional `branchId`, `cameraId`. Viewers are limited to granted cameras; an out-of-scope branch or camera is 404.
| Method | Path | Purpose |
|---|---|---|
| GET | `/filters` | Branches and cameras in the caller's scope, `today` (India) |
| GET | `/summary` | `{range, scope, totals, daily[], byType[], byBranch[], cameras[], usage (billing.manage only, else null), rollupUpdatedAt}` |
| GET | `/cameras/:id/timeline` | Camera details (no connection details) and status episodes from raw health checks (30 days) |
| GET | `/export?dataset=summary\|alerts\|cameras&format=pdf\|xlsx\|csv` | File download; 20/min per IP; audited |

### Training photos (`/tenant/training`)

All need `hygiene.manage`. People mark the photos; nothing here detects PPE.

| Method | Path | Notes |
|---|---|---|
| GET | `/` | Settings, cameras with their last result, counts per mark |
| PUT | `/settings` `{isActive, cameraIds[], start, end, everyMin, staffInformed}` | Turning on needs `staffInformed: true` (`consent_required`) |
| GET | `/samples`, `/samples/:id/image` | The next 30 photos to mark, and one photo |
| POST | `/samples/:id/label` `{cap, hairnet, mask, gloves, uniform, shoes}` | Each `yes`, `no` or `not_visible`; can be sent again to correct |
| DELETE | `/samples/:id`, `/` | Deletes one photo, or stops collecting and deletes all |

### Kitchen hygiene (`/tenant/hygiene`)
People make every judgement; nothing here is AI detection. Days and times are India time. Viewers see only the
cameras granted to them, and the checklist and temperatures of those cameras' branches.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/day?day=&branchId=` | `reports.view` | Checklist, temperatures, photos and totals for one day |
| GET | `/report?day=&branchId=&format=pdf\|xlsx` | `reports.view` | Daily report; the PDF ends with up to 12 photos, problems first |
| POST | `/photos` `{cameraId}` | `hygiene.record` | Asks for one photo now (202); the worker takes it |
| POST | `/photos/all` `{branchId?}` | `hygiene.record` | One photo from every camera that has photo times (202) |
| PUT | `/settings` `{photoDays}` | `hygiene.manage` | 1 to 90 days, default 1; also applies to stored hygiene photos |
| GET | `/photos/:id/image`, `/checklist-entries/:id/image` | `reports.view` | JPEG |
| POST | `/photos/:id/review` `{review: ok\|problem, problems[], note}` | `hygiene.record` | `problems` is required for `problem` |
| POST | `/checklist-items/:id/entry` `{day?, result: done\|problem, note, photoJpeg?}` | `hygiene.record` | Today or yesterday; `photoJpeg` is base64, up to 1.5 MB |
| POST | `/temperature-points/:id/readings` `{valueC, note}` | `hygiene.record` | Outside the limit needs a note (`action_required`) and notifies. Readings cannot be edited |
| GET | `/setup` | `hygiene.manage` | Everything the set-up page needs |
| PUT | `/schedules` `{cameraIds[], times[], days[]}` | `hygiene.manage` | Same times for several cameras, all or none |
| PUT, DELETE | `/schedules/:cameraId` `{times[], days[], isActive}` | `hygiene.manage` | Photo times; days 1 = Monday |
| POST, PUT, DELETE | `/checklist-items[/:id]`, `/temperature-points[/:id]` | `hygiene.manage` | A change retires the old row, so past reports stay the same |
| POST | `/packs` `{branchId, pack: kitchen_more\|hotel}` | `hygiene.manage` | Adds an extra ready-made list; nothing is removed or added twice |
| POST | `/starter` `{branchId, replace?}` | `hygiene.manage` | Ready-made list; `replace` retires the current one first |

### Support (`/tenant/support`, permission `support.manage`)
| Method | Path | Purpose |
|---|---|---|
| GET | `/tickets?status=active\|open\|pending\|resolved\|closed\|all&page` | Tickets and counts |
| POST | `/tickets` | `{subject, category, priority, body}` → 201 `{ticket}`; emails Super Admins |
| GET | `/tickets/:id` | Ticket and messages (internal notes never included; staff shown as "Lensmon AI support") |
| POST | `/tickets/:id/messages` | `{body}`; reopens a resolved ticket; 409 when closed |
| POST | `/tickets/:id/close` | Close |

## Webhooks (`/webhooks`, no session)
| Method | Path | Purpose |
|---|---|---|
| POST | `/razorpay` | Razorpay events. HMAC-SHA256 of the raw body must match `X-Razorpay-Signature` (else 400, not stored); de-duplicated by `X-Razorpay-Event-Id`; 500 on processing failure so Razorpay retries; 503 when Razorpay is not configured |

### Cameras (`/tenant`)
"Visible" means: every camera for Client Admins and `cameras.manage` holders; granted cameras for everyone else.

| Method | Path | Permission / notes |
|---|---|---|
| GET | `/cameras/meta` | Branches, Edge devices, vendor templates, plan usage, `liveVideoAvailable` |
| GET | `/cameras?status&branchId&search&favourites` | Visible cameras. Credentials are never included; `has_credentials` only |
| GET | `/cameras/:id` | Visible camera + 24 h uptime |
| POST | `/cameras/test` | cameras.manage · 20/min · probe without saving (SSRF-checked in direct mode) → report |
| POST | `/cameras` | cameras.manage · plan limit enforced · direct cameras are probed first (`skipTest` saves without testing); `private_address` etc. → 400 |
| PATCH | `/cameras/:id` | cameras.manage · re-probes direct cameras when connection details change |
| POST | `/cameras/:id/check` | cameras.manage · check now, records a health row |
| DELETE | `/cameras/:id` | cameras.manage · soft delete, credentials erased, gateway path removed |
| POST | `/cameras/:id/playback` | Visible · `{stream: "sub"|"main"}` → `{stream, whepUrl, token, expiresAt, sessionEndsAt, fallbackStream}`; audited as `camera.live_view`; 503 `live_video_unavailable` when no gateway |
| PUT/DELETE | `/cameras/:id/favourite` | Visible · per user |
| GET | `/cameras/:id/health?hours` | Visible · check history |
| GET | `/camera-health` | Visible cameras with uptime 24 h/7 d, recent checks; Edge devices |
| GET/PUT | `/users/:id/camera-grants` | users.manage · `{cameraIds}` replaces a viewer's grants |
| GET/POST | `/edge-devices` | cameras.manage · POST `{name, branchId}` → device + one-time `enrollmentCode` |
| PATCH | `/edge-devices/:id` | cameras.manage · rename |
| POST | `/edge-devices/:id/enrollment-code` | cameras.manage · new code (invalidates the current token) |
| POST | `/edge-devices/:id/revoke` | cameras.manage · token invalidated immediately |

### AI set-up (`/tenant`, permission `cameras.manage`)
| Method | Path | Notes |
|---|---|---|
| GET | `/ai/overview` | Plan's AI features, whether AI is installed, the active model, every camera's AI status, active rules and alerts in the last 7 days |
| GET | `/cameras/:id/ai` | Camera AI status, zones, rules, rule types with `allowed` (from the plan) and defaults, `emailDelivery` |
| PUT | `/cameras/:id/ai` | `{enabled}`. Turning on needs the AI service (503 `ai_unavailable`), an active subscription (403 `subscription_inactive`) and AI in the plan (403 `plan_no_ai`) |
| POST | `/cameras/:id/zones` | `{name, kind: include\|exclude, polygon: [[x,y]…]}`. Coordinates are normalised 0–1, 3–32 points, at most 20 zones per camera |
| PATCH / DELETE | `/zones/:id` | A zone used by a rule cannot be deleted (409 `zone_in_use`) or turned into an ignore zone |
| POST | `/cameras/:id/rules` | See "Rule body" below. At most 20 rules per camera. A type outside the plan returns 403 `rule_type_not_in_plan`; email without the plan feature returns 403 `email_not_in_plan` |
| PATCH | `/rules/:id` | Partial update, merged and validated as a whole |
| DELETE | `/rules/:id` | Soft delete; its alerts are kept |
| GET | `/ai/live?cameras=id,id` | `cameras.view`, at most 16, only cameras the user can see. Newest AI boxes, zones and their state per camera (`state`: on, off, no_rules, starting, problem). Results older than 10 s are never returned. Nothing is stored |
| POST / GET | `/zones/:id/reference` | The approved photo for an area check. POST takes one from the camera now; 409 `person_in_area` when somebody is there, 502 `no_video` |
| GET | `/ai/modules` | PPE / hand-hygiene readiness: module status and whether the plan includes it, placement roles, and each camera's site-survey role, measured video and suitability per module (`suitable`, `check`, `unsuitable`, `unknown`). Nothing is detected |
| PUT / DELETE | `/cameras/:id/placement` | `{role: entry\|sink\|work_table\|overview, notes?}`: what the camera looks at (site survey). Audited |

**Rule body.**
`{name, detectionType: person|vehicle|intrusion|loitering|tamper|obstruction|area_check|people_count|ppe|hand_hygiene, zoneId?, objectClasses?: [car|motorcycle|bus|truck], confidenceThreshold: 0.2–0.95, minDurationSec: 0–3600, cooldownSec: 10–86400, priority: critical|high|medium|low, notifyChannels: [in_app, email?], schedule?: {tz, windows:[{days:[1–7, Monday = 1], start:"HH:MM", end:"HH:MM"}]} | null, params?: {dwellSec?, ppeItems?: [mask|hairnet|gloves|uniform], minWashSec?: 10–120, windowMin?: 5–240, targetRatePct?: 50–100, entryZoneId?, mode?: items|clean, minChangedPct?: 3–80}, isEnabled}`

Rules for these fields:
- Intrusion and area checks need a zone. An area check also needs its approved photo before it can alert.
- Tamper and obstruction cannot have one.
- Vehicle types apply only to vehicle rules.
- `ppe` and `hand_hygiene` return 409 `module_not_released` until a Super Admin releases the module. PPE needs at least one item; hand hygiene needs a sink zone, and its entry zone must be a different zone on the same camera.
- A window that ends before it starts runs overnight and belongs to its start day.

### Alerts and notifications (`/tenant`)
| Method | Path | Notes |
|---|---|---|
| GET | `/alerts` | `alerts.view`. Only cameras the user can see. Filters: `status` (active\|resolved\|dismissed\|all), `priority`, `type`, `cameraId`, `branchId`, `verification`, `from`, `to`; paging with `before` + `limit` (≤100) → `{alerts, counts, nextBefore, canManage}` |
| GET | `/alerts/:id` | Alert, up to 100 detections (with model and inference time), activity. Marks the user's notifications for it as read. `snapshot_expired` is true once retention deleted the snapshot |
| POST | `/alerts/:id/actions` | `alerts.manage`. `{action, note?}` where action is `acknowledge`, `resolve`, `dismiss`, `confirm`, `false_positive` (also closes the alert), `comment` (needs `note`) or `reopen` (a reopened alert no longer absorbs new detections) |
| GET | `/media/snapshots/:file` | `alerts.view`. Evidence JPEG; only for visible cameras and before expiry; `cache-control: private` |
| GET | `/notifications` | The signed-in user's in-app notifications and unread count |
| POST | `/notifications/read` | `{ids?}`: marks those, or all, as read |
| GET / PUT | `/notification-preferences` | `{alertEmailMinPriority: critical\|high\|medium\|low\|none}` (the user's own) |

### Fix-it tasks (`/tenant/tasks`)
Everyone sees tasks of the cameras and locations they may see. `alerts.manage` or `hygiene.record` is needed to give, take, comment on and finish tasks; `hygiene.manage`, or having given the task, to change, check and cancel. Nobody without `hygiene.manage` can approve their own work.

| Method | Path | Notes |
|---|---|---|
| GET | `/` | `show` (open\|overdue\|done\|closed\|all), `mine`, `branchId`, `alertId`; up to 200, with counts |
| GET | `/people` | Who may do a task at a place: `branchId`, or `source` and `sourceId` |
| POST | `/` | `{source, sourceId?, branchId?, title, details?, priority, assigneeId?, dueAt?, photoRequired}`. One running task per problem (409 `task_exists`) |
| GET / PATCH | `/:id` | Detail with history; changing needs an open task |
| POST | `/:id/done` | `{note?, photoJpeg?}` (base64, 1.5 MB) |
| POST | `/:id/review` | `{result: approve\|send_back, note?, dueAt?}`; sending back needs a note |
| POST | `/:id/cancel`, `/:id/comments` | |
| GET | `/:id/photo/before`, `/:id/photo/after` | Kept as long as hygiene photos |

### Camera round (`/tenant/camera-round`)
`GET /` (`cameras.view`): the cameras the person may see, each with today's newest mark (India time) and its open tasks. `GET /:cameraId/people`: who may fix a problem there.
`POST /:cameraId` (`alerts.manage` or `hygiene.record`): `{result: ok\|problem, reason?, assigneeId?, photoJpeg?}`. A problem needs a reason and becomes a fix-it task (source `camera`) with the photo; returns `{taskId}`.
`GET`/`PUT /standards` (`cameras.manage`): the standard rules shown on the cameras, `{rules: [{text, cameraIds: null (all) \| [...]}]}`; the built-in list applies until the company saves its own.

### Daily summary (`/tenant/summary`)
`GET /?day=` (default yesterday, India time; only what the person may see), `GET`/`PUT /preferences` (`{at: "HH:MM"\|"off", email}`, the person's own; 08:00 for Client Admins and off for others until changed), `POST /send` (yesterday's, to yourself, now).

### Phone alerts (`/tenant/push`, the signed-in person's own)
`GET /` (server key, devices, lowest priority), `POST /devices`, `DELETE /devices/:id`, `PUT /preferences`, `POST /test`.
Every in-app notification is also sent to the person's devices within about 5 seconds (worker queue `push`). The server key is made on first use and stored encrypted; the worker needs outbound HTTPS to the browser makers' push services.

## Edge agent (`/edge/v1`, `Authorization: Bearer lmedge_…`)
| Method | Path | Notes |
|---|---|---|
| POST | `/enroll` | No auth · 10/min · `{code, hostname, agentVersion}` → device token (shown once) |
| GET | `/config` | This device's cameras, including decrypted credentials, plus ingest URL and publish credentials |
| GET | `/demand` | Which main streams are wanted now |
| POST | `/health` | Probe results per camera; updates status, stores ONVIF-discovered paths |

## Internal (never exposed publicly)
`POST /api/internal/media/auth?key=<MEDIA_HOOK_SECRET>`: MediaMTX auth hook. It is not proxied by the web
app, and the reverse proxy must not route it. User `ai` with the AI token may read only cameras with AI turned on.

**AI service** (`/api/internal/ai`, `Authorization: Bearer <AI_SERVICE_TOKEN>`, private network only)

| Method | Path | Notes |
|---|---|---|
| POST | `/models` | Registers `{name, version, licence, task, sha256?, sourceUrl?, labels}`. Licence must be on the allow-list (Apache-2.0, MIT, BSD-3-Clause, Proprietary-Owned, Commercial-Licensed) |
| GET | `/assignments` | AI-enabled cameras of active tenants, with their enabled, plan-allowed rules, zones, ignore zones and stream path |
| POST | `/status` | `{cameras:[{id, status: active\|error, message?, fps?, inferenceMs?, frames?}]}`. `frames` (analysed since the last report) is added to the tenant's daily `ai_frames` usage |
| POST | `/events` | `{eventId (UUID), cameraId, ruleId, detectionType, label?, confidence, bbox?, objectCount, trackId?, message, frameTs, inferenceMs?, modelId?, snapshotJpeg? (base64, ≤1.5 MB)}` → `{duplicate, alertId, newAlert, notified}`. A repeated `eventId` returns `duplicate: true`. Returns 409 `camera_not_analysed` or `rule_inactive` when AI or the rule is off |

Viewer extra permissions a Client Admin may grant: `alerts.manage`, `cameras.manage`,
`billing.manage`, `support.manage`, `hygiene.record`.
