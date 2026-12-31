/**
 * Prometheus metrics for the API and the worker.
 *
 * Served by a separate small HTTP server on METRICS_PORT (bound to METRICS_HOST), never through
 * the public API or the web proxy: metrics reveal internal names and volumes. In the production
 * compose file only Prometheus, on the private network, can reach it.
 *
 * Labels never carry tenant ids, user ids, emails or URLs with ids in them: routes are recorded
 * by their pattern (/api/tenant/cameras/:id), so cardinality stays bounded and no customer data
 * leaves the system through monitoring.
 */
import { createServer, type Server } from "node:http";
import type { FastifyInstance } from "fastify";
import client from "prom-client";
import type { Db } from "../db.js";
import { SYSTEM_CONTEXT } from "../db.js";

export type Metrics = ReturnType<typeof createMetrics>;

export function createMetrics(service: "api" | "worker", release = "dev") {
  const registry = new client.Registry();
  registry.setDefaultLabels({ service });
  client.collectDefaultMetrics({ register: registry, prefix: "lensmon_" });
  new client.Gauge({ name: "lensmon_build_info", help: "Build information (value is always 1)", labelNames: ["release"], registers: [registry] })
    .set({ release }, 1);
  return { registry };
}

/** HTTP request count and latency by route pattern, plus the database connection pool. */
export function instrumentFastify(app: FastifyInstance, registry: client.Registry, db: Db) {
  const requests = new client.Counter({
    name: "lensmon_http_requests_total", help: "HTTP requests handled by the API",
    labelNames: ["method", "route", "status_class"], registers: [registry],
  });
  const duration = new client.Histogram({
    name: "lensmon_http_request_duration_seconds", help: "API request latency",
    labelNames: ["method", "route"], buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10], registers: [registry],
  });
  app.addHook("onResponse", async (req, reply) => {
    const route = req.routeOptions?.url ?? "unmatched";
    requests.inc({ method: req.method, route, status_class: `${Math.floor(reply.statusCode / 100)}xx` });
    duration.observe({ method: req.method, route }, reply.elapsedTime / 1000);
  });
  instrumentPool(registry, db);
}

export function instrumentPool(registry: client.Registry, db: Db) {
  new client.Gauge({
    name: "lensmon_db_pool_connections", help: "PostgreSQL pool connections by state", labelNames: ["state"], registers: [registry],
    collect() {
      this.set({ state: "total" }, db.pool.totalCount);
      this.set({ state: "idle" }, db.pool.idleCount);
      this.set({ state: "waiting" }, db.pool.waitingCount);
    },
  });
}

/**
 * Platform-wide gauges read from the database (counts only, no customer identifiers). Collected by
 * the worker and cached for 30 s, so scrapes cost at most one set of queries per 30 s.
 */
export function instrumentPlatform(registry: client.Registry, db: Db) {
  // Every gauge waits for the same cached refresh: prom-client collects metrics in parallel.
  const gauge = (name: string, help: string, labelNames: string[] = []) =>
    new client.Gauge({ name, help, labelNames, registers: [registry], async collect() { await ensureFresh(); } });
  const cameras = gauge("lensmon_cameras", "Cameras by status", ["status"]);
  const aiStale = gauge("lensmon_ai_cameras_stale", "Cameras with AI on whose analysis has not reported for 5 minutes");
  const aiOn = gauge("lensmon_ai_cameras_enabled", "Cameras with AI analysis on");
  const emails = gauge("lensmon_email_queue", "Email notifications not yet sent, by status", ["status"]);
  const deletions = gauge("lensmon_storage_deletions_waiting", "Objects waiting to be deleted from object storage");
  const deletionsFailing = gauge("lensmon_storage_deletions_failing", "Objects whose deletion failed at least 3 times");
  const tenants = gauge("lensmon_tenants", "Client companies by status", ["status"]);
  const subs = gauge("lensmon_subscriptions", "Current subscriptions by effective status", ["status"]);
  const openAlerts = gauge("lensmon_alerts_open", "Open (not yet resolved or dismissed) alerts");
  const webhooksFailed = gauge("lensmon_webhooks_failed_24h", "Payment webhooks that failed processing or had a bad signature in the last 24 hours");
  const tickets = gauge("lensmon_support_tickets_open", "Open support tickets by priority", ["priority"]);
  const up = gauge("lensmon_platform_metrics_up", "1 when the last platform metrics query succeeded");

  let last = 0;
  let running: Promise<void> | null = null;
  function ensureFresh() {
    if (Date.now() - last <= 30_000) return Promise.resolve();
    running ??= refresh().finally(() => { running = null; });
    return running;
  }
  async function refresh() {
    try {
      await db.tx(SYSTEM_CONTEXT, async (c) => {
        const q = async (sql: string) => (await c.query(sql)).rows;
        cameras.reset();
        for (const r of await q("SELECT status, count(*)::int AS n FROM cameras WHERE deleted_at IS NULL GROUP BY status")) cameras.set({ status: r.status }, r.n);
        const [ai] = await q(`SELECT count(*) FILTER (WHERE ai_enabled)::int AS on,
          count(*) FILTER (WHERE ai_enabled AND (ai_last_seen_at IS NULL OR ai_last_seen_at < now() - interval '5 minutes'))::int AS stale
          FROM cameras c JOIN tenants t ON t.id = c.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL WHERE c.deleted_at IS NULL`);
        aiOn.set(ai.on); aiStale.set(ai.stale);
        emails.reset();
        for (const r of await q("SELECT status, count(*)::int AS n FROM notifications WHERE channel = 'email' AND status IN ('pending', 'failed') GROUP BY status")) emails.set({ status: r.status }, r.n);
        const [d] = await q("SELECT count(*)::int AS n, count(*) FILTER (WHERE attempts >= 3)::int AS failing FROM storage_deletions");
        deletions.set(d.n); deletionsFailing.set(d.failing);
        tenants.reset();
        for (const r of await q("SELECT CASE WHEN deleted_at IS NOT NULL THEN 'deleted' ELSE status END AS s, count(*)::int AS n FROM tenants GROUP BY 1")) tenants.set({ status: r.s }, r.n);
        subs.reset();
        for (const r of await q("SELECT effective_status AS s, count(*)::int AS n FROM current_subscriptions GROUP BY 1")) subs.set({ status: r.s }, r.n);
        openAlerts.set((await q("SELECT count(*)::int AS n FROM alerts WHERE status IN ('open', 'notified', 'acknowledged', 'under_review')"))[0].n);
        webhooksFailed.set((await q(`SELECT count(*)::int AS n FROM webhook_events
          WHERE received_at > now() - interval '24 hours' AND (NOT signature_valid OR processing_error IS NOT NULL)`))[0].n);
        tickets.reset();
        for (const r of await q("SELECT priority, count(*)::int AS n FROM support_tickets WHERE status IN ('open', 'pending') GROUP BY 1")) tickets.set({ priority: r.priority }, r.n);
      });
      up.set(1);
    } catch {
      up.set(0);
    }
    last = Date.now();
  }
  new client.Gauge({
    name: "lensmon_platform_metrics_age_seconds", help: "Age of the cached platform metrics", registers: [registry],
    async collect() { await ensureFresh(); this.set((Date.now() - last) / 1000); },
  });
}

/** Job outcomes and the time of each queue's last successful job (for "worker stalled" alerts). */
export function instrumentJobs(registry: client.Registry) {
  const jobs = new client.Counter({ name: "lensmon_jobs_total", help: "Background jobs by queue and result", labelNames: ["queue", "result"], registers: [registry] });
  const dur = new client.Histogram({ name: "lensmon_job_duration_seconds", help: "Background job duration", labelNames: ["queue"],
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 15, 60, 300], registers: [registry] });
  const lastOk = new client.Gauge({ name: "lensmon_job_last_success_timestamp_seconds", help: "Unix time of the last successful job", labelNames: ["queue"], registers: [registry] });
  const queues: { name: string; counts: () => Promise<Record<string, number>> }[] = [];
  let readOk = 1;
  let reading: Promise<void> | null = null;
  const readQueues = () => (reading ??= (async () => {
    try {
      for (const q of queues) {
        const c = await q.counts();
        for (const state of ["waiting", "active", "delayed", "failed"]) depth.set({ queue: q.name, state }, c[state] ?? 0);
      }
      readOk = 1;
    } catch { readOk = 0; }
  })().finally(() => { setTimeout(() => { reading = null; }, 1000).unref(); }));
  const depth = new client.Gauge({ name: "lensmon_queue_jobs", help: "Jobs in each queue by state", labelNames: ["queue", "state"],
    registers: [registry], async collect() { await readQueues(); } });
  new client.Gauge({
    name: "lensmon_queue_metrics_up", help: "1 when queue depths could be read from Redis", registers: [registry],
    async collect() { await readQueues(); this.set(readOk); },
  });
  return {
    watchQueue(name: string, counts: () => Promise<Record<string, number>>) { queues.push({ name, counts }); },
    completed(queue: string, seconds: number | null) {
      jobs.inc({ queue, result: "completed" });
      if (seconds != null) dur.observe({ queue }, seconds);
      lastOk.set({ queue }, Date.now() / 1000);
    },
    failed(queue: string) { jobs.inc({ queue, result: "failed" }); },
  };
}

/** Starts the metrics endpoint; returns null when METRICS_PORT is 0. */
export function serveMetrics(registry: client.Registry, host: string, port: number): Server | null {
  if (!port) return null;
  const server = createServer(async (req, res) => {
    if (req.method !== "GET" || (req.url !== "/metrics" && req.url !== "/healthz")) { res.writeHead(404).end(); return; }
    if (req.url === "/healthz") { res.writeHead(200, { "content-type": "text/plain" }).end("ok\n"); return; }
    try {
      const body = await registry.metrics();
      res.writeHead(200, { "content-type": registry.contentType }).end(body);
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain" }).end(`metrics error: ${(err as Error).message}\n`);
    }
  });
  server.listen(port, host);
  return server;
}
