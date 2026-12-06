# Lensmon AI — Dependencies, Licences and Running Costs

> All prices are **rough estimates as of late 2026, for planning only**. Check current vendor
> pricing before committing. INR figures assume roughly ₹85 = $1.

## 1. Software dependencies and licences

| Component | Licence | Commercial SaaS use |
|---|---|---|
| Next.js, React, Tailwind CSS | MIT | ✅ |
| Fastify, zod, pg, BullMQ | MIT | ✅ |
| @node-rs/argon2 | MIT | ✅ |
| PostgreSQL | PostgreSQL licence | ✅ |
| Redis 7.0.x | BSD-3 (7.4+ is RSALv2/SSPL; use 7.2, Valkey or a managed Redis) | ✅ with care |
| MediaMTX | MIT | ✅ |
| FFmpeg | LGPL-2.1 (if built without GPL components) | ✅ Run as a separate program, not linked. The Debian `ffmpeg` package in the AI and Edge images is a **GPL build**. On our own servers (AI image) that is not distribution. The **Edge image is given to customers**, so include FFmpeg's licence and a source offer, or switch to an LGPL-only build. **Legal check needed before selling Edge devices.** |
| FastAPI, ONNX Runtime, OpenCV | MIT / MIT / Apache-2.0 | ✅ |
| **YOLOX** (Megvii), **RT-DETR** (original repo) | Apache-2.0 | ✅ **YOLOX Nano/Tiny/S 0.1.1rc0 ONNX in use** (checksums pinned) |
| Ultralytics YOLOv5/v8/v11 | **AGPL-3.0** | ❌ unless an Ultralytics Enterprise licence is bought |
| COCO-pretrained weights | Model licence follows the repo; COCO images are CC-BY | ✅ generally, but get legal confirmation |

## 2. External services (owner must provide)

| Service | Purpose | Est. cost |
|---|---|---|
| Domain + DNS (e.g. Cloudflare) | `lensmon.ai` or similar | ₹1–8k/year (`.ai` domains are expensive) |
| Razorpay | Payments | No setup fee; about 2% per domestic transaction + GST (verify current rate) |
| Transactional email (Resend / Postmark / AWS SES) | Alerts, invites, resets | SES about $0.10 per 1,000; Resend/Postmark about $15–20/month for small volumes |
| WhatsApp BSP (optional) | WhatsApp alerts | Meta per-message template fees + BSP fee; check current India rate card |
| Error tracking (Sentry) | Monitoring | Free tier, then about $26+/month |

## 3. Infrastructure — starter (first ~20 clients, ~100 cameras, edge AI)

| Item | Example | Est. monthly |
|---|---|---|
| App server (API + web + worker) | 4 vCPU / 8 GB VPS | $40–80 |
| Managed PostgreSQL with PITR | 2 vCPU / 4 GB | $30–70 |
| Redis | managed small, or on the app server | $0–15 |
| Video gateway (MediaMTX) | 4 vCPU, good bandwidth | $40–80 + egress |
| Object storage | 200 GB snapshots | $3–10 |
| Backups (separate account) | | $5–10 |
| **Total** | | **≈ $120–270 / month (₹10k–23k)** |

## 4. The cost that decides the business model: video bandwidth and cloud AI

Rough figures (to be **measured** in Phase 4/8):

* A camera sub-stream (640×360 to 720p H.264) is about **0.3–1 Mbps**. A main stream at 1080p is about **2–4 Mbps**.
* Continuously streaming 1,000 cameras to the cloud on sub-streams means **0.3–1 Gbps of
  sustained ingress**, before anyone watches anything. Many hosts don't bill ingress, but the
  servers, network capacity and decoding CPU/GPU are real costs.
* A cloud GPU (NVIDIA T4/L4-class) costs about **$250–600/month** on demand. How many cameras
  one GPU can serve depends mostly on **video decoding**, not the neural network. Decoding
  only keyframes at 1 fps on sub-streams might serve dozens to a few hundred cameras per GPU.
  This is an **unmeasured** range.

**Implication for pricing.** Starter is ₹999 for 4 cameras, about **₹250 (~$3) per camera
per month**. Running cloud AI 24×7 on every camera at that price is risky. Three ways to
protect margin, which the architecture supports:

1. **Edge AI by default.** Inference runs on the customer-site Edge box, and the cloud only
   receives events and snapshots. Cloud cost per camera drops to cents. The Edge box can be
   sold or rented (for example ₹8–25k one-time, or a monthly hardware fee).
2. **Cloud AI as a premium add-on**, metered in `usage_records` (frames processed).
3. **Live view on demand.** A stream is only pulled to the cloud while someone is watching.

## 5. Customer-site hardware (Edge mode)

| Option | Use | Est. price (India) |
|---|---|---|
| Raspberry Pi 5 (8 GB) + case + SSD | Relay only, or AI for 2–4 cameras at low fps | ₹10–14k |
| Intel N100 mini-PC (16 GB) | Relay + CPU/iGPU AI for ~4–8 cameras | ₹15–25k |
| NVIDIA Jetson Orin Nano | GPU AI for ~8–16 cameras | ₹30–45k |

The camera counts in this table are estimates and must be benchmarked.
