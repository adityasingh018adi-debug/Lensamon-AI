/**
 * Super Admin system status: health checks, release, database and evidence storage size, queues,
 * and when each background queue last finished a job. Counts and sizes only; no customer data.
 * Long-term history and alerting live in Prometheus/Grafana (docs/operations/monitoring.md).
 */
import type { FastifyInstance } from "fastify";
import { requireSuperAdmin, dbContext } from "../auth/context.js";
import { runHealthChecks } from "../observability/health.js";

export const WORKER_HEARTBEAT_KEY = "lensmon:worker:last-success";
export const QUEUES = [
  { name: "camera-health", label: "Camera health checks", everySec: 60 },
  { name: "notifications", label: "Alert emails, summaries, late tasks and AI retention", everySec: 15 },
  { name: "billing", label: "Billing (renewals, reminders, reconciliation)", everySec: 60 },
  { name: "reports", label: "Report rollups", everySec: 600 },
  { name: "privacy", label: "Privacy retention", everySec: 3600 },
  { name: "hygiene", label: "Kitchen hygiene photos and reminders", everySec: 15 },
  { name: "push", label: "Phone alerts", everySec: 5 },
  { name: "training", label: "Training photos (hairnet AI)", everySec: 60 },
] as const;
const startedAt = new Date();

export default async function systemRoutes(app: FastifyInstance) {
  const { db, redis, config } = app.deps;

  app.get("/", async (req) => {
    const a = requireSuperAdmin(req);
    const [{ checks }, data, beats] = await Promise.all([
      runHealthChecks(app.deps),
      db.tx(dbContext(a), async (c) => {
        const one = async (sql: string) => (await c.query(sql)).rows[0];
        return {
          database: {
            ...(await one("SELECT pg_database_size(current_database())::bigint AS bytes, current_setting('server_version') AS version")),
            migrations: await one("SELECT count(*)::int AS applied, max(filename) AS latest FROM schema_migrations"),
            largestTables: (await c.query(
              `SELECT c.relname AS name, pg_total_relation_size(c.oid)::bigint AS bytes, greatest(c.reltuples, 0)::bigint AS approx_rows
               FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 8`)).rows,
          },
          evidence: (await c.query(
            `SELECT storage, count(*)::int AS objects, coalesce(sum(bytes), 0)::bigint AS bytes FROM media_objects GROUP BY storage ORDER BY storage`)).rows,
          storageDeletions: await one("SELECT count(*)::int AS waiting, count(*) FILTER (WHERE attempts >= 3)::int AS failing FROM storage_deletions"),
          emails: await one(`SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'failed')::int AS failed
                             FROM notifications WHERE channel = 'email'`),
        };
      }),
      redis ? redis.hgetall(WORKER_HEARTBEAT_KEY).catch(() => null) : Promise.resolve(null),
    ]);
    const now = Date.now();
    return {
      release: config.APP_RELEASE ?? "development",
      environment: config.NODE_ENV,
      startedAt,
      node: process.version,
      storageDriver: config.STORAGE_DRIVER,
      errorReporting: !!config.SENTRY_DSN,
      metricsEndpoint: config.METRICS_PORT > 0,
      checks,
      ...data,
      queues: QUEUES.map((q) => {
        const at = beats?.[q.name] ? Number(beats[q.name]) : null;
        const age = at ? Math.round((now - at) / 1000) : null;
        return { ...q, lastSuccessAt: at ? new Date(at) : null, status: beats === null ? "unknown" : age === null ? "never" : age > q.everySec * 3 + 120 ? "late" : "ok" };
      }),
    };
  });
}
