/**
 * Report read queries. Every query runs inside a tenant (or platform) transaction, so RLS still
 * scopes rows to the tenant. On top of that, `Filter.viewerUserId` limits a Client Viewer to the
 * cameras granted to them, exactly like the rest of the client API.
 *
 * Parameter layout shared by all tenant queries:
 *   $1 from (date), $2 to (date) — India calendar days, inclusive
 *   $3 branch id | null, $4 camera id | null, $5 viewer user id | null
 * Health and AI-event figures come from camera_daily_stats (rollup); alerts are read directly.
 */
import type pg from "pg";

export type Filter = { from: string; to: string; branchId: string | null; cameraId: string | null; viewerUserId: string | null };

const IST = "Asia/Kolkata";
const params = (f: Filter) => [f.from, f.to, f.branchId, f.cameraId, f.viewerUserId];
/** Cameras in scope (alias c). Deleted cameras stay in scope so past alerts still count. */
const CAM = `($3::uuid IS NULL OR c.branch_id = $3::uuid) AND ($4::uuid IS NULL OR c.id = $4::uuid)
  AND ($5::uuid IS NULL OR c.id IN (SELECT g.camera_id FROM user_visible_cameras g WHERE g.user_id = $5::uuid))`;
const START = `(($1::date)::timestamp AT TIME ZONE '${IST}')`;
const END = `((($2::date) + 1)::timestamp AT TIME ZONE '${IST}')`;

export async function tenantSummary(c: pg.PoolClient, f: Filter, opts: { usage: boolean }) {
  const p = params(f);
  const [totals] = (await c.query(`
    SELECT count(*)::int AS alerts,
           count(*) FILTER (WHERE al.priority = 'critical')::int AS critical,
           count(*) FILTER (WHERE al.priority = 'high')::int AS high,
           count(*) FILTER (WHERE al.priority = 'medium')::int AS medium,
           count(*) FILTER (WHERE al.priority = 'low')::int AS low,
           count(*) FILTER (WHERE al.acknowledged_at IS NOT NULL)::int AS acknowledged,
           count(*) FILTER (WHERE al.status = 'resolved')::int AS resolved,
           count(*) FILTER (WHERE al.verification = 'confirmed')::int AS confirmed,
           count(*) FILTER (WHERE al.verification = 'false_positive')::int AS false_positive,
           round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM al.acknowledged_at - al.first_seen_at)) / 60)::numeric, 1)::float AS median_ack_minutes
    FROM alerts al JOIN cameras c ON c.id = al.camera_id
    WHERE al.first_seen_at >= ${START} AND al.first_seen_at < ${END} AND ${CAM}`, p)).rows;

  const [health] = (await c.query(`
    SELECT coalesce(sum(s.health_checks), 0)::int AS checks, coalesce(sum(s.online_checks), 0)::int AS online,
           coalesce(sum(s.outages), 0)::int AS outages, coalesce(sum(s.ai_events), 0)::int AS ai_events,
           round(100.0 * sum(s.online_checks) / nullif(sum(s.health_checks), 0), 2)::float AS uptime_pct,
           max(s.updated_at) AS updated_at
    FROM camera_daily_stats s JOIN cameras c ON c.id = s.camera_id
    WHERE s.day BETWEEN $1::date AND $2::date AND ${CAM}`, p)).rows;

  const daily = (await c.query(`
    WITH days AS (SELECT d::date AS day FROM generate_series($1::date, $2::date, interval '1 day') d),
    a AS (
      SELECT (al.first_seen_at AT TIME ZONE '${IST}')::date AS day,
             count(*) FILTER (WHERE al.priority = 'critical')::int AS critical,
             count(*) FILTER (WHERE al.priority = 'high')::int AS high,
             count(*) FILTER (WHERE al.priority = 'medium')::int AS medium,
             count(*) FILTER (WHERE al.priority = 'low')::int AS low
      FROM alerts al JOIN cameras c ON c.id = al.camera_id
      WHERE al.first_seen_at >= ${START} AND al.first_seen_at < ${END} AND ${CAM} GROUP BY 1
    ),
    h AS (
      SELECT s.day, sum(s.health_checks)::int AS checks, sum(s.online_checks)::int AS online,
             sum(s.outages)::int AS outages, sum(s.ai_events)::int AS ai_events
      FROM camera_daily_stats s JOIN cameras c ON c.id = s.camera_id
      WHERE s.day BETWEEN $1::date AND $2::date AND ${CAM} GROUP BY 1
    )
    SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
           coalesce(a.critical, 0) AS critical, coalesce(a.high, 0) AS high, coalesce(a.medium, 0) AS medium, coalesce(a.low, 0) AS low,
           coalesce(a.critical + a.high + a.medium + a.low, 0) AS alerts,
           coalesce(h.ai_events, 0) AS ai_events, coalesce(h.outages, 0) AS outages, coalesce(h.checks, 0) AS checks,
           round(100.0 * h.online / nullif(h.checks, 0), 2)::float AS uptime_pct
    FROM days d LEFT JOIN a ON a.day = d.day LEFT JOIN h ON h.day = d.day ORDER BY d.day`, p)).rows;

  const byType = (await c.query(`
    SELECT al.detection_type, count(*)::int AS alerts, count(*) FILTER (WHERE al.priority = 'critical')::int AS critical
    FROM alerts al JOIN cameras c ON c.id = al.camera_id
    WHERE al.first_seen_at >= ${START} AND al.first_seen_at < ${END} AND ${CAM}
    GROUP BY 1 ORDER BY alerts DESC, 1`, p)).rows;

  const byBranch = (await c.query(`
    WITH cams AS (SELECT c.id, c.branch_id FROM cameras c WHERE ${CAM}),
    a AS (SELECT cams.branch_id, count(*)::int AS alerts, count(*) FILTER (WHERE al.priority = 'critical')::int AS critical
          FROM alerts al JOIN cams ON cams.id = al.camera_id
          WHERE al.first_seen_at >= ${START} AND al.first_seen_at < ${END} GROUP BY 1),
    h AS (SELECT cams.branch_id, sum(s.health_checks)::int AS checks, sum(s.online_checks)::int AS online, sum(s.outages)::int AS outages
          FROM camera_daily_stats s JOIN cams ON cams.id = s.camera_id
          WHERE s.day BETWEEN $1::date AND $2::date GROUP BY 1)
    SELECT b.id, b.name, (SELECT count(*) FROM cameras c WHERE c.branch_id = b.id AND c.deleted_at IS NULL AND ${CAM})::int AS cameras,
           coalesce(a.alerts, 0) AS alerts, coalesce(a.critical, 0) AS critical, coalesce(h.outages, 0) AS outages,
           round(100.0 * h.online / nullif(h.checks, 0), 2)::float AS uptime_pct
    FROM branches b LEFT JOIN a ON a.branch_id = b.id LEFT JOIN h ON h.branch_id = b.id
    WHERE b.id IN (SELECT branch_id FROM cams)
    ORDER BY alerts DESC, b.name`, p)).rows;

  const cameras = await cameraRows(c, f);

  let usage = null;
  if (opts.usage) {
    const rows = (await c.query(`
      SELECT metric, sum(quantity)::bigint AS total, max(quantity)::bigint AS peak,
             (array_agg(quantity ORDER BY day DESC))[1]::bigint AS latest
      FROM usage_records WHERE day BETWEEN $1::date AND $2::date GROUP BY metric`, [f.from, f.to])).rows;
    const m = Object.fromEntries(rows.map((r) => [r.metric, r]));
    usage = {
      ai_frames: Number(m.ai_frames?.total ?? 0),
      ai_events: Number(m.ai_events?.total ?? 0),
      notifications_sent: Number(m.notifications_sent?.total ?? 0),
      cameras_connected_peak: Number(m.cameras_connected?.peak ?? 0),
      storage_bytes_latest: Number(m.storage_bytes?.latest ?? 0),
    };
  }

  return {
    range: { from: f.from, to: f.to, days: daily.length },
    totals: { ...totals, ...health, cameras: cameras.filter((x) => !x.deleted).length },
    daily, byType, byBranch, cameras, usage,
    rollupUpdatedAt: health.updated_at ?? null,
  };
}

export async function cameraRows(c: pg.PoolClient, f: Filter) {
  return (await c.query(`
    WITH s AS (
      SELECT s.camera_id, sum(s.health_checks)::int AS checks, sum(s.online_checks)::int AS online,
             sum(s.outages)::int AS outages, sum(s.ai_events)::int AS ai_events
      FROM camera_daily_stats s WHERE s.day BETWEEN $1::date AND $2::date GROUP BY 1
    ),
    a AS (
      SELECT al.camera_id, count(*)::int AS alerts, count(*) FILTER (WHERE al.priority = 'critical')::int AS critical
      FROM alerts al WHERE al.first_seen_at >= ${START} AND al.first_seen_at < ${END} GROUP BY 1
    )
    SELECT c.id, c.name, c.location, b.id AS branch_id, b.name AS branch, c.status, c.ai_enabled,
           c.deleted_at IS NOT NULL AS deleted, c.last_connected_at,
           coalesce(s.checks, 0) AS checks, coalesce(s.outages, 0) AS outages, coalesce(s.ai_events, 0) AS ai_events,
           round(100.0 * s.online / nullif(s.checks, 0), 2)::float AS uptime_pct,
           coalesce(a.alerts, 0) AS alerts, coalesce(a.critical, 0) AS critical
    FROM cameras c JOIN branches b ON b.id = c.branch_id
    LEFT JOIN s ON s.camera_id = c.id LEFT JOIN a ON a.camera_id = c.id
    WHERE ${CAM} AND (c.deleted_at IS NULL OR a.alerts > 0 OR s.checks > 0)
    ORDER BY b.name, c.name`, params(f))).rows;
}

export async function alertLog(c: pg.PoolClient, f: Filter, limit: number) {
  const rows = (await c.query(`
    SELECT al.first_seen_at, al.last_seen_at, c.name AS camera, b.name AS branch, al.detection_type, al.priority,
           al.status, al.verification, al.title, al.event_count, al.max_confidence,
           al.acknowledged_at, ack.full_name AS acknowledged_by, al.resolved_at, res.full_name AS resolved_by, al.resolution_note
    FROM alerts al JOIN cameras c ON c.id = al.camera_id JOIN branches b ON b.id = c.branch_id
    LEFT JOIN tenant_users ack ON ack.id = al.acknowledged_by
    LEFT JOIN tenant_users res ON res.id = al.resolved_by
    WHERE al.first_seen_at >= ${START} AND al.first_seen_at < ${END} AND ${CAM}
    ORDER BY al.first_seen_at DESC LIMIT $6`, [...params(f), limit + 1])).rows;
  return { rows: rows.slice(0, limit), truncated: rows.length > limit };
}

/** Status episodes from raw health checks (kept 30 days): one row per change of status. */
export async function cameraTimeline(c: pg.PoolClient, cameraId: string, f: Filter) {
  return (await c.query(`
    WITH x AS (
      SELECT h.checked_at, h.status, h.error_code, h.error_message,
             lag(h.status) OVER (ORDER BY h.checked_at) AS prev,
             lead(h.checked_at) OVER (ORDER BY h.checked_at) AS next_at
      FROM camera_health h WHERE h.camera_id = $1
        AND h.checked_at >= (($2::date)::timestamp AT TIME ZONE '${IST}') AND h.checked_at < ((($3::date) + 1)::timestamp AT TIME ZONE '${IST}')
    ),
    starts AS (SELECT checked_at, status, error_code, error_message FROM x WHERE prev IS DISTINCT FROM status)
    SELECT s.checked_at AS started_at, s.status, s.error_code, left(s.error_message, 200) AS error_message,
           lead(s.checked_at) OVER (ORDER BY s.checked_at) AS ended_at
    FROM starts s ORDER BY s.checked_at DESC LIMIT 300`, [cameraId, f.from, f.to])).rows;
}

// ------------------------------------------------------------------ platform
export async function platformSummary(c: pg.PoolClient, from: string, to: string) {
  const p = [from, to];
  const [revenue] = (await c.query(`
    SELECT coalesce(sum(amount_paise) FILTER (WHERE status IN ('captured', 'refunded', 'partially_refunded')), 0)::bigint AS gross_paise,
           coalesce(sum(refunded_paise) FILTER (WHERE status IN ('captured', 'refunded', 'partially_refunded')), 0)::bigint AS refunded_paise,
           count(*) FILTER (WHERE status IN ('captured', 'refunded', 'partially_refunded'))::int AS payments,
           count(*) FILTER (WHERE status = 'failed')::int AS failed
    FROM payments WHERE coalesce(captured_at, created_at) >= ${START} AND coalesce(captured_at, created_at) < ${END}`, p)).rows;
  const revenueDaily = (await c.query(`
    WITH days AS (SELECT d::date AS day FROM generate_series($1::date, $2::date, interval '1 day') d)
    SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
           coalesce(sum(pm.amount_paise - pm.refunded_paise), 0)::bigint AS net_paise, count(pm.id)::int AS payments
    FROM days d LEFT JOIN payments pm ON (pm.captured_at AT TIME ZONE '${IST}')::date = d.day
      AND pm.status IN ('captured', 'refunded', 'partially_refunded')
    GROUP BY d.day ORDER BY d.day`, p)).rows;
  const [tenants] = (await c.query(`
    SELECT count(*) FILTER (WHERE t.deleted_at IS NULL)::int AS total,
           count(*) FILTER (WHERE t.created_at >= ${START} AND t.created_at < ${END})::int AS new_in_range,
           count(*) FILTER (WHERE cs.effective_status = 'active')::int AS active,
           count(*) FILTER (WHERE cs.effective_status = 'trialing')::int AS trialing,
           count(*) FILTER (WHERE cs.effective_status = 'past_due')::int AS past_due,
           count(*) FILTER (WHERE cs.effective_status IN ('suspended', 'expired', 'cancelled') OR cs.effective_status IS NULL)::int AS inactive
    FROM tenants t LEFT JOIN current_subscriptions cs ON cs.tenant_id = t.id WHERE t.deleted_at IS NULL`, p)).rows;
  const [support] = (await c.query(`
    SELECT count(*) FILTER (WHERE created_at >= ${START} AND created_at < ${END})::int AS opened,
           count(*) FILTER (WHERE resolved_at >= ${START} AND resolved_at < ${END})::int AS resolved,
           count(*) FILTER (WHERE status IN ('open', 'pending'))::int AS open_now,
           count(*) FILTER (WHERE status = 'open' AND last_message_by = 'client')::int AS awaiting_staff,
           round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_response_at - created_at))
                  FILTER (WHERE created_at >= ${START} AND created_at < ${END}) / 3600)::numeric, 1)::float AS median_first_response_hours
    FROM support_tickets`, p)).rows;
  const tenantRows = await platformTenantRows(c, from, to);
  return { range: { from, to }, revenue: { ...revenue, net_paise: Number(revenue.gross_paise) - Number(revenue.refunded_paise) }, revenueDaily, tenants, support, tenantRows };
}

export async function platformTenantRows(c: pg.PoolClient, from: string, to: string) {
  return (await c.query(`
    WITH u AS (
      SELECT tenant_id,
             sum(quantity) FILTER (WHERE metric = 'ai_frames')::bigint AS ai_frames,
             sum(quantity) FILTER (WHERE metric = 'ai_events')::bigint AS ai_events,
             sum(quantity) FILTER (WHERE metric = 'notifications_sent')::bigint AS notifications_sent,
             max(quantity) FILTER (WHERE metric = 'cameras_connected')::bigint AS cameras_connected_peak,
             (array_agg(quantity ORDER BY day DESC) FILTER (WHERE metric = 'storage_bytes'))[1]::bigint AS storage_bytes
      FROM usage_records WHERE day BETWEEN $1::date AND $2::date GROUP BY 1
    ),
    a AS (SELECT tenant_id, count(*)::int AS alerts FROM alerts
          WHERE first_seen_at >= ${START} AND first_seen_at < ${END} GROUP BY 1),
    pm AS (SELECT tenant_id, sum(amount_paise - refunded_paise)::bigint AS net_paise FROM payments
           WHERE status IN ('captured', 'refunded', 'partially_refunded') AND captured_at >= ${START} AND captured_at < ${END} GROUP BY 1),
    cam AS (SELECT tenant_id, count(*)::int AS cameras FROM cameras WHERE deleted_at IS NULL GROUP BY 1),
    st AS (SELECT tenant_id, count(*)::int AS open_tickets FROM support_tickets WHERE status IN ('open', 'pending') GROUP BY 1)
    SELECT t.id, t.name, cs.plan_name, cs.effective_status AS status, coalesce(cam.cameras, 0) AS cameras,
           cs.total_camera_limit AS camera_limit,
           coalesce(u.cameras_connected_peak, 0) AS cameras_connected_peak, coalesce(u.ai_frames, 0) AS ai_frames,
           coalesce(u.ai_events, 0) AS ai_events, coalesce(a.alerts, 0) AS alerts,
           coalesce(u.notifications_sent, 0) AS notifications_sent, coalesce(u.storage_bytes, 0) AS storage_bytes,
           coalesce(pm.net_paise, 0) AS net_paise, coalesce(st.open_tickets, 0) AS open_tickets
    FROM tenants t LEFT JOIN current_subscriptions cs ON cs.tenant_id = t.id
    LEFT JOIN u ON u.tenant_id = t.id LEFT JOIN a ON a.tenant_id = t.id LEFT JOIN pm ON pm.tenant_id = t.id
    LEFT JOIN cam ON cam.tenant_id = t.id LEFT JOIN st ON st.tenant_id = t.id
    WHERE t.deleted_at IS NULL ORDER BY t.name`, [from, to])).rows;
}
