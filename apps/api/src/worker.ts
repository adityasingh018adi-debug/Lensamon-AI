/**
 * Background worker (BullMQ on Redis): camera health checks, media gateway reconciliation,
 * alert email delivery, AI data retention, report rollups and billing (grace/suspension, reminders, Razorpay reconciliation).
 * Run one or more instances next to the API:  pnpm --filter @lensmon/api worker
 * Checks are queued per camera, so adding worker instances scales checks horizontally.
 */
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import { loadConfig } from "./config.js";
import { createDb } from "./db.js";
import { CredentialVault } from "./security/credentials.js";
import { DisabledGateway, MediaMtxGateway } from "./media/gateway.js";
import { probeCamera } from "./cameras/probe.js";
import { checkCameraEndpoint } from "./security/ssrf.js";
import { createMailer } from "./lib/mailer.js";
import { SettingsStore } from "./lib/settings.js";
import { escalateDue, pruneAiData, sendDueEmails } from "./workers/notifications.js";
import { giveUpClips } from "./alerts/clips.js";
import { createJudgeQuality, measureQuality } from "./cameras/quality.js";
import { watchOutages } from "./workers/outages.js";
import { sendMorningSummaries } from "./workers/summary.js";
import { remindOverdueTasks } from "./workers/tasks.js";
import { deliverPushes } from "./push/service.js";
import { backfillDays, backfillMissing, runRollup } from "./workers/rollup.js";
import { captureDue, planPhotos, remindMissedTemperatures } from "./workers/hygiene.js";
import { createDetect } from "./ai/check.js";
import { createClothingAi } from "./ai/clothing.js";
import { trainClothing } from "./workers/clothing.js";
import { collectTraining } from "./workers/training.js";
import { grabFrame } from "./hygiene/capture.js";
import { runRetention } from "./privacy/retention.js";
import { createObjectStore } from "./storage/objects.js";
import { WORKER_HEARTBEAT_KEY } from "./routes/system.js";
import { flushErrorReports, initErrorReporting, reportError } from "./observability/errors.js";
import { createMetrics, instrumentJobs, instrumentPlatform, instrumentPool, serveMetrics } from "./observability/metrics.js";
import { drainStorageDeletions } from "./storage/deletions.js";
import { queueReminders, reconcileOrders, runLifecycle } from "./workers/billing.js";
import { HttpRazorpay } from "./billing/razorpay.js";
import { checkCamera, dueDirectCameras, HEALTH_RETENTION_DAYS, markSilentEdgeCameras, pruneHealth, reconcileGateway, type HealthDeps } from "./workers/health.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL, name: "lensmon-worker" });
initErrorReporting({ dsn: config.SENTRY_DSN, environment: config.SENTRY_ENVIRONMENT, release: config.APP_RELEASE, service: "worker" });
if (!config.REDIS_URL) {
  log.fatal("REDIS_URL is required for the worker");
  process.exit(1);
}
const url = new URL(config.REDIS_URL);
const connection = {
  host: url.hostname, port: Number(url.port || 6379),
  username: url.username || undefined, password: url.password ? decodeURIComponent(url.password) : undefined,
  db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
  tls: url.protocol === "rediss:" ? {} : undefined,
  maxRetriesPerRequest: null,
};

const deps: HealthDeps = {
  db: createDb(config.DATABASE_URL),
  vault: new CredentialVault(config.CREDENTIALS_ENCRYPTION_KEYS),
  gateway: config.MEDIA_GATEWAY_ENABLED
    ? new MediaMtxGateway(config.MEDIAMTX_API_URL, config.MEDIAMTX_API_USER, config.MEDIAMTX_API_PASSWORD!)
    : new DisabledGateway(),
  cameraNet: { probe: (i, o) => probeCamera(i, o), checkEndpoint: (h, p) => checkCameraEndpoint(h, p) },
  log,
};

const QUEUE = "camera-health";
const queue = new Queue(QUEUE, { connection });
let sweepCount = 0;

const worker = new Worker(QUEUE, async (job) => {
  if (job.name === "sweep") {
    const n = sweepCount++;
    const ids = await dueDirectCameras(deps.db);
    const minute = Math.floor(Date.now() / 60_000);
    await queue.addBulk(ids.map((id) => ({
      name: "check", data: { cameraId: id },
      opts: { jobId: `check-${id}-${minute}`, removeOnComplete: 1000, removeOnFail: 1000, attempts: 1 },
    })));
    const silent = await markSilentEdgeCameras(deps.db);
    const outages = await watchOutages(deps.db, config.APP_ORIGIN, log);
    if (outages.stopped || outages.reminded || outages.back) log.info(outages, "camera outages told");
    let reconcile = null;
    if (n % 5 === 0) reconcile = await reconcileGateway(deps).catch((err) => { log.warn({ err }, "gateway reconcile failed"); return null; });
    let pruned = 0;
    if (n % 60 === 0) pruned = await pruneHealth(deps.db);
    log.info({ queued: ids.length, silentEdgeCameras: silent, reconcile, pruned }, "health sweep");
    return;
  }
  if (job.name === "check") return checkCamera(deps, job.data.cameraId);
}, { connection, concurrency: Number(process.env.HEALTH_CONCURRENCY ?? 20) });

// Alert emails (every 15 s) and AI retention (hourly).
const mailer = createMailer(config, log as never);
const objects = createObjectStore(config);
const settings = new SettingsStore(deps.db);
const NQUEUE = "notifications";
const nqueue = new Queue(NQUEUE, { connection });
let nCount = 0;
const nworker = new Worker(NQUEUE, async (job) => {
  if (job.name !== "deliver") return;
  await giveUpClips(deps.db);
  const escalated = await escalateDue(deps.db, config.APP_ORIGIN, log);
  if (escalated) log.info({ escalated }, "alerts escalated");
  const late = await remindOverdueTasks(deps.db, config.APP_ORIGIN, log);
  if (late) log.info({ late }, "late tasks reminded");
  const summaries = await sendMorningSummaries(deps.db, config.APP_ORIGIN, log);
  if (summaries) log.info({ summaries }, "morning summaries");
  const r = await sendDueEmails(deps.db, mailer, log);
  if (r.sent || r.failed) log.info(r, "alert emails");
  const n = nCount++;
  if (n % 240 === 0) {
    const s = await settings.get();
    log.info(await pruneAiData(deps.db, s["ai.event_retention_days"]), "AI data retention");
  }
  // Objects of deleted snapshots (expiry, camera deletion, company purge): about once a minute.
  if (n % 4 === 0) {
    const d = await drainStorageDeletions(deps.db, objects);
    if (d.deleted || d.failed) log.info(d, "object storage deletions");
  }
}, { connection, concurrency: 1 });
nworker.on("failed", (job, err) => log.warn({ job: job?.name, err: err.message }, "notification job failed"));

// Phone alerts (every 5 s). Their own queue: a slow push service never delays emails or escalations.
const UQUEUE = "push";
const uqueue = new Queue(UQUEUE, { connection });
const uworker = new Worker(UQUEUE, async (job) => {
  if (job.name !== "deliver") return;
  const r = await deliverPushes(deps.db, deps.vault, config.APP_ORIGIN, log);
  if (r.sent || r.failed) log.info(r, "phone alerts");
}, { connection, concurrency: 1 });
uworker.on("failed", (job, err) => log.warn({ job: job?.name, err: err.message }, "phone alert job failed"));

worker.on("failed", (job, err) => log.warn({ job: job?.name, id: job?.id, err: err.message }, "job failed"));

// Billing (every minute): lifecycle, reminders, and Razorpay reconciliation every 5 minutes.
const razorpay = config.RAZORPAY_KEY_ID ? new HttpRazorpay(config.RAZORPAY_KEY_ID, config.RAZORPAY_KEY_SECRET!, config.RAZORPAY_API_URL) : null;
const BQUEUE = "billing";
const bqueue = new Queue(BQUEUE, { connection });
let bCount = 0;
const bworker = new Worker(BQUEUE, async (job) => {
  if (job.name !== "billing") return;
  const s = await settings.get();
  const life = await runLifecycle(deps.db, s["billing.grace_period_days"]);
  const rem = await queueReminders(deps.db, config.APP_ORIGIN, s["billing.renewal_reminder_days"]);
  let rec = null;
  if (bCount++ % 5 === 0) rec = await reconcileOrders(deps.db, razorpay, s["billing.grace_period_days"], log);
  if (life.changed || life.pastDue || life.expired || life.suspended || rem.reminders || (rec && (rec.paid || rec.expired || rec.errors))) {
    log.info({ ...life, ...rem, reconcile: rec }, "billing");
  }
}, { connection, concurrency: 1 });
bworker.on("failed", (job, err) => log.warn({ job: job?.name, err: err.message }, "billing job failed"));

// Report rollups (every 10 minutes); fills missing past days once at start.
const RQUEUE = "reports";
const rqueue = new Queue(RQUEUE, { connection });
let backfilled = false;
const rworker = new Worker(RQUEUE, async (job) => {
  if (job.name !== "rollup") return;
  if (!backfilled) {
    const s = await settings.get();
    const rows = await backfillMissing(deps.db, backfillDays(s["ai.event_retention_days"], HEALTH_RETENTION_DAYS));
    backfilled = true;
    if (rows) log.info({ rows }, "report rollup backfill");
  }
  await runRollup(deps.db);
}, { connection, concurrency: 1 });
rworker.on("failed", (job, err) => log.warn({ job: job?.name, err: err.message }, "report rollup failed"));

// Privacy retention (hourly): purge deleted companies after their restore window, anonymise removed
// users, prune old notifications, sessions, login attempts and audit logs.
const PQUEUE = "privacy";
const pqueue = new Queue(PQUEUE, { connection });
const pworker = new Worker(PQUEUE, async (job) => {
  if (job.name !== "retention") return;
  const r = await runRetention(deps.db, await settings.get());
  log.info(r, "privacy retention");
}, { connection, concurrency: 1 });
pworker.on("failed", (job, err) => log.warn({ job: job?.name, err: err.message }, "privacy retention failed"));

// Kitchen hygiene (every 15 s): scheduled and requested photos; reminders and the morning summary about once a minute.
const HQUEUE = "hygiene";
const hqueue = new Queue(HQUEUE, { connection });
let hCount = 0;
const hworker = new Worker(HQUEUE, async (job) => {
  if (job.name !== "hygiene") return;
  if (hCount++ % 4 === 0) {
    await remindMissedTemperatures(deps.db);
  }
  await planPhotos(deps.db);
  if (!config.MEDIA_GATEWAY_ENABLED) return;
  const r = await captureDue({ db: deps.db, gateway: deps.gateway, objects, grab: grabFrame, log, rtspUrl: config.MEDIA_RTSP_READ_URL,
    user: config.MEDIAMTX_API_USER, password: config.MEDIAMTX_API_PASSWORD! });
  if (r.captured || r.failed) log.info(r, "hygiene photos");
}, { connection, concurrency: 1 });
hworker.on("failed", (job, err) => log.warn({ job: job?.name, err: err.message }, "hygiene job failed"));

// Training photos for the PPE module (every minute). Its own queue, so it never delays hygiene photos.
const TQUEUE = "training";
const tqueue = new Queue(TQUEUE, { connection });
const detect = createDetect(config.AI_SERVICE_URL, config.AI_SERVICE_TOKEN);
const judge = createJudgeQuality(config.AI_SERVICE_URL, config.AI_SERVICE_TOKEN);
const clothingAi = createClothingAi(config.AI_SERVICE_URL, config.AI_SERVICE_TOKEN);
const tworker = new Worker(TQUEUE, async (job) => {
  if (job.name !== "collect") return;
  const t = await trainClothing({ db: deps.db, objects, ai: clothingAi, log });
  if (t.photos || t.tested) log.info(t, "clothing checks tested");
  if (!config.MEDIA_GATEWAY_ENABLED) return;
  const capture = { db: deps.db, gateway: deps.gateway, objects, grab: grabFrame, log, rtspUrl: config.MEDIA_RTSP_READ_URL, user: config.MEDIAMTX_API_USER, password: config.MEDIAMTX_API_PASSWORD! };
  const q = await measureQuality({ ...capture, judge });
  if (q.measured || q.failed) log.info(q, "picture quality measured");
  const r = await collectTraining({ ...capture, detect });
  if (r.cameras) log.info(r, "training photos");
}, { connection, concurrency: 1, lockDuration: 300_000 });
tworker.on("failed", (job, err) => log.warn({ job: job?.name, err: err.message }, "training job failed"));

// Metrics (private network only) and error reports for every queue.
const { registry } = createMetrics("worker", config.APP_RELEASE);
instrumentPool(registry, deps.db);
instrumentPlatform(registry, deps.db);
const jobMetrics = instrumentJobs(registry);
const heartbeat = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 });
for (const [name, q, w] of [["camera-health", queue, worker], [NQUEUE, nqueue, nworker], [BQUEUE, bqueue, bworker],
  [RQUEUE, rqueue, rworker], [PQUEUE, pqueue, pworker], [HQUEUE, hqueue, hworker], [TQUEUE, tqueue, tworker], [UQUEUE, uqueue, uworker]] as const) {
  jobMetrics.watchQueue(name, () => q.getJobCounts("waiting", "active", "delayed", "failed"));
  w.on("completed", (job) => {
    jobMetrics.completed(name, job.finishedOn && job.processedOn ? (job.finishedOn - job.processedOn) / 1000 : null);
    // Heartbeat for the Super Admin system status page.
    heartbeat.hset(WORKER_HEARTBEAT_KEY, name, String(Date.now())).catch(() => {});
  });
  w.on("failed", (job, err) => { jobMetrics.failed(name); reportError(err, { job: `${name}:${job?.name ?? "?"}` }); });
}
const metricsServer = serveMetrics(registry, config.METRICS_HOST, config.METRICS_PORT);

await pqueue.upsertJobScheduler("retention", { every: 3_600_000 }, { name: "retention", opts: { removeOnComplete: 20, removeOnFail: 20 } });
await rqueue.upsertJobScheduler("rollup", { every: 600_000 }, { name: "rollup", opts: { removeOnComplete: 20, removeOnFail: 20 } });
await nqueue.upsertJobScheduler("deliver-notifications", { every: 15_000 }, { name: "deliver", opts: { removeOnComplete: 50, removeOnFail: 50 } });
await bqueue.upsertJobScheduler("billing", { every: 60_000 }, { name: "billing", opts: { removeOnComplete: 50, removeOnFail: 50 } });
await hqueue.upsertJobScheduler("hygiene", { every: 15_000 }, { name: "hygiene", opts: { removeOnComplete: 20, removeOnFail: 20 } });
await uqueue.upsertJobScheduler("push", { every: 5_000 }, { name: "deliver", opts: { removeOnComplete: 20, removeOnFail: 20 } });
await tqueue.upsertJobScheduler("training", { every: 60_000 }, { name: "collect", opts: { removeOnComplete: 20, removeOnFail: 20 } });
await queue.upsertJobScheduler("health-sweep", { every: 60_000 }, { name: "sweep", opts: { removeOnComplete: 100, removeOnFail: 100 } });
log.info({ gateway: deps.gateway.enabled }, "worker started");

const shutdown = async () => {
  log.info("worker stopping");
  await worker.close();
  await nworker.close();
  await bworker.close();
  await bqueue.close();
  await rworker.close();
  await rqueue.close();
  await hworker.close();
  await hqueue.close();
  await tworker.close();
  await tqueue.close();
  await uworker.close();
  await uqueue.close();
  await pworker.close();
  await pqueue.close();
  await queue.close();
  await nqueue.close();
  await deps.db.close();
  metricsServer?.close();
  heartbeat.disconnect();
  await flushErrorReports();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
