# Lensmon AI — Development Roadmap

Each phase ends with a checkpoint: tests pass, `PROGRESS.md` is updated, and the branch is
pushed. A feature counts as done only when its tests pass.

| Phase | Scope | Exit criteria | Needs from owner |
|---|---|---|---|
| **1. Audit & design** | Audit skipped (no file supplied, owner chose to start fresh). Architecture, DB design, roadmap, costs. | Docs in `docs/` | — |
| **2. Commercial foundation** | Brand and logo, public website, login/logout, sessions, password reset flow, Super Admin (clients, plans, manual subscription assignment, platform metrics), Client Admin (profile, branches, users), Viewer role, RLS tenant isolation, audit log, full schema migrated | Auth, RBAC and tenant-isolation tests green; app runs locally end to end | — |
| **3. Camera system** | Camera CRUD + limits, encrypted credentials, SSRF guard, connection wizard with real RTSP/ONVIF probing, MediaMTX gateway, WebRTC live grid (1/4/9/16), health checker worker, Edge agent v1 | Test against a real RTSP source (MediaMTX test stream + ffmpeg) for success, auth failure, offline, invalid URL, unsupported | One or more real cameras or an NVR for field testing |
| **4. AI engine** | FastAPI inference service, YOLOX/RT-DETR (Apache-2.0) ONNX, frame sampler, person/vehicle detection, zone intrusion, loitering, tamper/obstruction, rule engine, cooldown, event grouping, alerts centre, in-app + email notifications | Rule engine unit tests; recorded-clip evaluation report with measured precision/recall; duplicate-suppression tests | Sample footage from real sites (with consent) for evaluation |
| **5. SaaS billing** | Razorpay orders and subscriptions, signature + webhook verification, idempotency, invoices with GST, coupons, upgrades/downgrades, extra cameras, grace period, suspension, renewal reminders, reconciliation | Razorpay test-mode tests: success, failure, duplicate webhook, expiry, renewal, cancellation | Razorpay account (test + live keys), GSTIN, invoice details |
| **6. Reporting** | Dashboards with real charts, PDF/XLSX/CSV exports, branch and camera history, support tickets, usage rollups | Export tests; reports respect tenant/viewer permissions — ✅ done | — |
| **7. Security hardening** | TOTP 2FA, security headers/CSP review, dependency audit, penetration-style tenant isolation suite, privacy controls (retention, deletion, data export), privacy and surveillance policy drafts | Security checklist fully ticked; external review recommended — ✅ done (external review still recommended) | Legal review of privacy policy and terms (Indian DPDP Act 2023) |
| **8. Production deployment** | Domain, TLS, managed Postgres + PITR, Redis, object storage, GPU/CPU inference nodes, monitoring (Prometheus/Grafana, Sentry), backups + restore drill, load tests | Load test report; restore drill recorded — ✅ done in the lab (`operations/load-test-2026-12.md`, `operations/restore-drills/2026-12-06.md`). Deploying to the real server, PITR and the GPU node wait on the owner's accounts (`operations/launch-checklist.md`) | Domain, cloud account, email provider, WhatsApp BSP (optional) |
| **9. PPE & hand hygiene (planned)** | Mask, hairnet, gloves, uniform; handwashing action recognition with a configurable time rule, without facial recognition. Plan in `05-ppe-and-hygiene-plan.md`. Groundwork built (release gate, rule types, site survey, suitability check, labelling guide); detection not built | Field evaluation on a held-out site meets the targets in that plan | Pilot site, cameras at entries and sinks, consented footage for labelling |

## Optional / later
* WhatsApp alerts via an authorised BSP (Meta Cloud API, Gupshup, Interakt, etc.).
* Cloud recording tiers (separately priced storage add-on).
* Mobile app (React Native) using the same API.
* SSO (SAML/OIDC) for enterprise clients.
