# Reports, exports and support (Phase 6)

## 1. Client reports

**Reports** (permission `reports.view`, held by Client Admins and Viewers by default) shows one period at a time:
- the last 7, 30 or 90 days, the last 12 months, or custom dates (at most 366 days, India time);
- optionally one branch or one camera.

It contains:
- **Key figures:**
  - alerts, by priority;
  - camera uptime;
  - outages;
  - AI events;
  - median time to acknowledge an alert;
  - false alarms among the alerts that were reviewed.
- **Charts:**
  - alerts per day (hover for the priority breakdown);
  - camera uptime per day;
  - AI events per day;
  - alerts by type.

  Each daily chart has **Show table** for the same numbers as a table.
- **Usage** (only for users with the billing permission, because it is company-wide):
  - AI frames analysed;
  - notifications sent;
  - peak cameras connected in a day;
  - evidence storage.
- **Branches** and **Cameras** tables, linking to the history pages.
- **Download:**
  - monitoring summary;
  - alert log;
  - camera uptime.

  Each comes as PDF, Excel (XLSX) or CSV.

**Branch history** (`/app/reports/branches/:id`) and **Camera history** (`/app/reports/cameras/:id`) show the same report for one branch or camera. Camera history also lists the camera's **status changes** (online, unstable, offline, …) with how long each lasted. These come from raw health checks, which are kept for 30 days.

### Definitions (also printed on the page and in exports)

| Figure | Meaning |
|---|---|
| Camera uptime | Share of health checks that found the camera **online**. Unstable counts as not online. Days without checks are left blank, never shown as 0% or 100%. |
| Outage | A camera going from online or unstable to offline, authentication failed or error. |
| Median time to acknowledge | Median of (acknowledged − first seen) over alerts acknowledged in the period. |
| False alarms | Alerts marked *false positive* out of all alerts marked confirmed or false positive. |
| Branch | The camera's **current** branch. If a camera moves, its history moves with it. |

### Who sees what

- **Tenant boundary.** The tenant always comes from the session. RLS scopes every query.
- **Viewers** see only the cameras granted to them:
  - in figures, charts, tables and exports;
  - in the branch and camera lists of the filter.

  A branch with no granted camera, or a camera that is not granted, answers **404**, never an empty report. The same applies to another company's ids.
- **Usage** is hidden from users without `billing.manage`.
- **Super Admins** use the platform report (section 3), not client reports.

## 2. Rollups (how the numbers are kept)

Raw health checks are deleted after 30 days, and AI events after `ai.event_retention_days`. To let reports cover up to a year, the worker keeps daily summaries:

- **`camera_daily_stats`**: per camera per India day:
  - health checks, split into online, unstable and offline;
  - outages;
  - AI events.
- **`usage_records`**: per company per day:
  - `cameras_connected`;
  - `ai_events`;
  - `notifications_sent`;
  - `storage_bytes` (evidence snapshots held, recorded for the current day only).

  `ai_frames` is added live by the AI ingest. `stream_minutes` is **not measured** and never written.

The **reports** worker queue runs every **10 minutes**. It recomputes **today**, and also **yesterday** during the first two hours after midnight, for late data. A finished day is never recomputed: its raw data may already be partly deleted.

When the worker starts, it fills in past days that have **no** summary yet:
- it goes back as far as raw data is still complete (at most 28 days);
- it never overwrites an existing day.

Pages show "Health and AI figures updated … ago". Alerts are read directly, so they are always current.

Clients can read these tables but cannot write them (RLS in migration 0011). The only exception is the AI ingest's `ai_frames` metric.

## 3. Platform report (Super Admin → Reports)

For a chosen period:
- **Money received:**
  - net received (captured payments minus refunds made on them);
  - payment count;
  - failed attempts;
  - net received per day.
- **Clients:** total and new clients, and subscriptions by state.
- **Support:** tickets opened and resolved, open now, and median time to first reply.
- **Per-client table:**
  - plan and status;
  - cameras and limit;
  - peak cameras connected;
  - AI frames and AI events;
  - alerts;
  - emails sent;
  - evidence storage;
  - net received;
  - open tickets.

The same report downloads as PDF, Excel or CSV. Amounts include GST. This is a management view, **not** accounting: use the invoices for the books.

## 4. Exports

| Format | Details |
|---|---|
| **CSV** | UTF-8 with BOM (Excel shows ₹ and Indian-language names), CRLF. Cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'`, so a camera name or alert title cannot run as a spreadsheet formula. |
| **XLSX** | Written by Lensmon AI (zip by `fflate`, MIT). A *Summary* sheet holds the figures; each table gets its own sheet with a bold, frozen header. Numbers are stored as numbers. |
| **PDF** | `pdfkit` (MIT), A4 landscape. Header with the company and period; tables repeat their header on each page; footer shows the company, scope, "Confidential" and page numbers. |

Other rules:
- **Times.** All times are India time, `YYYY-MM-DD HH:mm`.
- **Row limits.**
  - Alert log: 50,000 rows in CSV/XLSX and 2,000 in PDF. The file says when it was cut.
  - Period: at most 366 days.
- **Abuse and audit.**
  - Exports are GET downloads sent with `Cache-Control: no-store`.
  - At most **20 per minute** from one IP address (rate limited).
  - Every export is **audited** (`report.exported` / `platform.report_exported`), recording dataset, format, period, filters and row count.
- **PDF font limit.** The PDF uses the built-in Helvetica font, which covers Latin text only. Names in other scripts (for example Devanagari) appear as "?" **in the PDF only**; CSV and Excel keep them. A Unicode font (for example Noto Sans, OFL) can be embedded later.

## 5. Support tickets

**Client (Support, permission `support.manage`: Client Admins; Viewers only if granted)**
- Open a ticket:
  - subject;
  - category (general, camera, AI, billing, account, bug);
  - priority (low, normal, high, urgent);
  - message.
- Reply. Replying to a resolved ticket reopens it.
- Close. A closed ticket takes no more replies; open a new one instead.
- The list shows tickets waiting for the client's reply.
- Staff appear as "Lensmon AI support". Staff names and internal notes are never sent to clients.
- At most 50 open tickets per company. Ticket creation is rate limited.

**Super Admin (Support tickets)**
- Queue: tickets waiting on Lensmon AI first, then by priority. Filters by status, assignee and search (subject, client, `#number`).
- Ticket page:
  - **Reply to client** (then wait on client, mark resolved or keep open);
  - **Internal note**;
  - assignee (active Super Admins only), priority and status;
  - client, plan and first-reply time.

**Emails** go through the email queue with retries:
- a new ticket or client reply goes to the assignee, or to all active Super Admins;
- a staff reply or resolution goes to the person who opened the ticket, or to the Client Admins if that person has left.

**Enforced by the database (migration 0011)**
- RLS hides internal notes from clients.
- A client context cannot:
  - insert an internal or "staff" message;
  - assign a ticket or change its priority, number or owner (trigger);
  - delete tickets or messages.

Every ticket action is audited.

**Not built:**
- attachments;
- SLA timers and escalation;
- canned replies;
- replying by email;
- satisfaction ratings.

## 6. Tests

- **`apps/api/test/reports.test.ts`** (21 tests):
  - rollup maths, backfill never overwriting, RLS write lock;
  - admin vs viewer scope, out-of-scope 404s, cross-tenant isolation, filters, timeline, period validation;
  - CSV (BOM, formula neutralising), XLSX (sheets, numbers), PDF (text extracted from the file), viewer exports, audit, platform report.
- **`apps/api/test/support.test.ts`** (13 tests):
  - ticket flow, staff emails and worker delivery;
  - viewer permission, cross-tenant 404s, role separation;
  - internal notes hidden (API and database);
  - database guards, assignment rules, resolve and close.
- **`e2e/reports.cjs`** (11 steps, browser):
  - reports, tooltip, table view;
  - downloads checked for content;
  - camera and branch history;
  - viewer scope and refusal;
  - full support round trip;
  - platform report;
  - phone layout.

  Screenshots are in `docs/screenshots/phase6/`. They use **synthetic demo history** from `apps/api/test/lab-history.ts` (DEMO_MODE only; every camera and alert it makes says "demo history").
