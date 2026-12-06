/**
 * Daily rollups for reports (run by the worker every 10 minutes).
 *
 * - camera_daily_stats: health checks by result, outages (a camera going from online or unstable to offline/failing) and AI events per camera per India day.
 * - usage_records: cameras_connected, ai_events, notifications_sent and storage_bytes per tenant
 *   per India day. ai_frames is added live by the AI ingest and is never touched here.
 *   stream_minutes is not measured, so it is never written.
 *
 * Raw health checks and AI events are pruned on their own schedules, so a finished day must never
 * be recomputed from partly-pruned data. Each run therefore recomputes only today (and yesterday
 * during the first two hours after midnight, for late data). On worker start, `backfillMissing`
 * fills days that have no rollup yet, without overwriting any existing row.
 */
import type pg from "pg";
import type { Db } from "../db.js";
import { SYSTEM_CONTEXT } from "../db.js";

const IST = "Asia/Kolkata";

/** India calendar day (YYYY-MM-DD) `offset` days from `now`. */
export function istDay(now: Date, offset = 0): string {
  const d = new Date(now.getTime() + 5.5 * 3600_000 + offset * 86400_000);
  return d.toISOString().slice(0, 10);
}

async function rollupDay(c: pg.PoolClient, day: string, mode: "upsert" | "missing", tenantId: string | null) {
  const conflict = mode === "upsert";
  const tenantFilter = tenantId ? "AND x.tenant_id = $2::uuid" : "";
  const params: unknown[] = tenantId ? [day, tenantId] : [day];

  // Per camera: checks by result and outages (online/unstable -> offline, auth failed or error), using the last check before
  // the day as the starting state.
  const cams = await c.query(`
    WITH bounds AS (
      SELECT ($1::date)::timestamp AT TIME ZONE '${IST}' AS s, ($1::date + 1)::timestamp AT TIME ZONE '${IST}' AS e
    ),
    checks AS (
      SELECT h.tenant_id, h.camera_id, h.checked_at, h.status,
             lag(h.status) OVER (PARTITION BY h.camera_id ORDER BY h.checked_at) AS prev
      FROM camera_health h, bounds b
      WHERE h.checked_at >= b.s - interval '1 day' AND h.checked_at < b.e
    ),
    health AS (
      SELECT x.tenant_id, x.camera_id,
             count(*)::int AS health_checks,
             count(*) FILTER (WHERE x.status = 'online')::int AS online_checks,
             count(*) FILTER (WHERE x.status = 'unstable')::int AS unstable_checks,
             count(*) FILTER (WHERE x.status IN ('offline', 'auth_failed', 'error'))::int AS offline_checks,
             count(*) FILTER (WHERE x.status IN ('offline', 'auth_failed', 'error') AND x.prev IN ('online', 'unstable'))::int AS outages
      FROM checks x, bounds b WHERE x.checked_at >= b.s ${tenantFilter}
      GROUP BY 1, 2
    ),
    events AS (
      SELECT x.tenant_id, x.camera_id, count(*)::int AS ai_events
      FROM ai_events x, bounds b WHERE x.frame_ts >= b.s AND x.frame_ts < b.e ${tenantFilter}
      GROUP BY 1, 2
    )
    INSERT INTO camera_daily_stats AS t (tenant_id, camera_id, day, health_checks, online_checks, unstable_checks, offline_checks, outages, ai_events)
    SELECT coalesce(h.tenant_id, e.tenant_id), coalesce(h.camera_id, e.camera_id), $1::date,
           coalesce(h.health_checks, 0), coalesce(h.online_checks, 0), coalesce(h.unstable_checks, 0),
           coalesce(h.offline_checks, 0), coalesce(h.outages, 0), coalesce(e.ai_events, 0)
    FROM health h FULL JOIN events e ON e.camera_id = h.camera_id
    ON CONFLICT (tenant_id, camera_id, day) ${conflict ? `DO UPDATE SET
      health_checks = EXCLUDED.health_checks, online_checks = EXCLUDED.online_checks,
      unstable_checks = EXCLUDED.unstable_checks, offline_checks = EXCLUDED.offline_checks,
      outages = EXCLUDED.outages, ai_events = EXCLUDED.ai_events, updated_at = now()` : "DO NOTHING"}`, params);

  // A camera that had stats earlier in the day but whose raw rows vanished keeps its row; nothing
  // is deleted here.

  // Per tenant usage.
  const usage = await c.query(`
    WITH bounds AS (
      SELECT ($1::date)::timestamp AT TIME ZONE '${IST}' AS s, ($1::date + 1)::timestamp AT TIME ZONE '${IST}' AS e
    ),
    m AS (
      SELECT x.tenant_id, 'cameras_connected'::text AS metric, count(DISTINCT x.camera_id)::bigint AS q
        FROM camera_health x, bounds b WHERE x.checked_at >= b.s AND x.checked_at < b.e AND x.status = 'online' ${tenantFilter} GROUP BY 1
      UNION ALL
      SELECT x.tenant_id, 'ai_events', count(*)::bigint
        FROM ai_events x, bounds b WHERE x.frame_ts >= b.s AND x.frame_ts < b.e ${tenantFilter} GROUP BY 1
      UNION ALL
      SELECT x.tenant_id, 'notifications_sent', count(*)::bigint
        FROM notifications x, bounds b WHERE x.sent_at >= b.s AND x.sent_at < b.e ${tenantFilter} GROUP BY 1
      UNION ALL
      -- storage held now (evidence snapshots); only meaningful for today, so skipped for past days
      SELECT x.tenant_id, 'storage_bytes', sum(x.bytes)::bigint
        FROM media_objects x, bounds b WHERE b.e > now() AND b.s <= now() ${tenantFilter} GROUP BY 1
    )
    INSERT INTO usage_records AS t (tenant_id, day, metric, quantity)
    SELECT tenant_id, $1::date, metric, q FROM m
    ON CONFLICT (tenant_id, day, metric) ${conflict ? "DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now()" : "DO NOTHING"}`, params);

  return { cameraRows: cams.rowCount ?? 0, usageRows: usage.rowCount ?? 0 };
}

/** Recomputes today (and yesterday shortly after midnight). Optionally for one tenant (tests). */
export async function runRollup(db: Db, now = new Date(), tenantId: string | null = null) {
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    const today = await rollupDay(c, istDay(now), "upsert", tenantId);
    const istHour = new Date(now.getTime() + 5.5 * 3600_000).getUTCHours();
    const yesterday = istHour < 2 ? await rollupDay(c, istDay(now, -1), "upsert", tenantId) : null;
    return { today, yesterday };
  });
}

/** Fills past days that have no rollup yet; never overwrites. `days` is bounded by raw retention. */
export async function backfillMissing(db: Db, days: number, now = new Date(), tenantId: string | null = null) {
  let rows = 0;
  for (let i = 1; i <= days; i++) {
    const r = await db.tx(SYSTEM_CONTEXT, (c) => rollupDay(c, istDay(now, -i), "missing", tenantId));
    rows += r.cameraRows + r.usageRows;
  }
  return rows;
}

/** Backfill window: within both health (30 days) and AI event retention, minus a safety day. */
export function backfillDays(eventRetentionDays: number, healthRetentionDays = 30) {
  return Math.max(0, Math.min(healthRetentionDays, eventRetentionDays) - 2);
}
