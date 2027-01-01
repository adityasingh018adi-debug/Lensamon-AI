/**
 * Turns AI events into alerts.
 *
 * - Idempotent: the AI service sends its own event id; a retried delivery is recognised and ignored.
 * - Grouping: an event joins the open alert of the same camera and rule (one "episode"), unless that
 *   alert has been quiet for longer than the grouping window. Then the old alert is left as it is
 *   (still open if nobody handled it) and a new episode starts.
 * - Notifications: only a new episode notifies people (in-app for everyone who can see the camera;
 *   email for those whose preference covers the priority, when the rule and plan allow email).
 */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { alertLabel } from "../ai/rules.js";
import { requestClip, waitingClip } from "./clips.js";
import { snapshotObjectKey, type ObjectStore } from "../storage/objects.js";

export const PRIORITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const TZ = "Asia/Kolkata";

export type EventInput = {
  eventId: string;
  cameraId: string;
  ruleId: string;
  detectionType: string;
  label: string | null;
  confidence: number;
  bbox: number[] | null;
  objectCount: number;
  trackId: number | null;
  message: string;
  frameTs: Date;
  inferenceMs: number | null;
  modelId: string | null;
  snapshot: Buffer | null;
};

export type RuleRow = { id: string; name: string; detection_type: string; priority: string; notify_channels: string[] };
export type CameraRow = { id: string; tenant_id: string; name: string; branch_id: string; branch_name: string };

export type IngestResult = { duplicate: boolean; alertId: string | null; newAlert: boolean; notified: number; /** Set when a clip of this new alert is wanted. */ clipId: string | null };

/**
 * Stores an evidence snapshot: in the row (no object store) or in the object store under the
 * tenant's prefix. The upload happens inside the caller's transaction, after the duplicate check,
 * so a retried event does not upload twice. If the transaction fails after the upload, the object
 * is orphaned; the bucket's lifecycle rule (docs/operations/object-storage.md) removes it.
 */
export async function storeSnapshot(c: pg.PoolClient, tenantId: string, cameraId: string | null, jpeg: Buffer, retentionDays: number,
  store: ObjectStore | null = null, kind: "snapshot" | "staff_photo" | "training" = "snapshot"): Promise<string> {
  const id = randomUUID();
  const key = `snapshots/${id}.jpg`;
  if (store) {
    const objectKey = snapshotObjectKey(tenantId, id);
    await store.put(objectKey, jpeg, "image/jpeg");
    await c.query(
      `INSERT INTO media_objects (key, tenant_id, camera_id, kind, content_type, storage, object_key, bytes, expires_at)
       VALUES ($1, $2, $3, $7, 'image/jpeg', 's3', $4, $5, now() + make_interval(days => $6))`,
      [key, tenantId, cameraId, objectKey, jpeg.length, retentionDays, kind]);
    return key;
  }
  await c.query(
    `INSERT INTO media_objects (key, tenant_id, camera_id, kind, content_type, data, bytes, expires_at)
     VALUES ($1, $2, $3, $7, 'image/jpeg', $4, $5, now() + make_interval(days => $6))`,
    [key, tenantId, cameraId, jpeg, jpeg.length, retentionDays, kind]);
  return key;
}

/** Runs inside a transaction in the camera's tenant context. */
export async function ingestEvent(
  c: pg.PoolClient, cam: CameraRow, rule: RuleRow, ev: EventInput,
  opts: { groupingMinutes: number; snapshotDays: number; emailAllowed: boolean; appOrigin: string; objects?: ObjectStore | null },
): Promise<IngestResult> {
  const ins = await c.query(
    `INSERT INTO ai_events (tenant_id, camera_id, rule_id, model_id, detection_type, label, confidence, bbox, frame_ts,
                            inference_ms, client_event_id, track_id, object_count, message)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     ON CONFLICT (tenant_id, client_event_id) WHERE client_event_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [cam.tenant_id, cam.id, rule.id, ev.modelId, rule.detection_type, ev.label, ev.confidence, ev.bbox ? JSON.stringify(ev.bbox) : null,
     ev.frameTs, ev.inferenceMs, ev.eventId, ev.trackId, ev.objectCount, ev.message.slice(0, 500)]);
  const confidence = ev.label === "people_low" ? null : ev.confidence; // "nobody there" has no confidence score
  if (!ins.rowCount) return { duplicate: true, alertId: null, newAlert: false, notified: 0, clipId: await waitingClip(c, ev.eventId) };
  const eventDbId = ins.rows[0].id as string;

  const snapKey = ev.snapshot ? await storeSnapshot(c, cam.tenant_id, cam.id, ev.snapshot, opts.snapshotDays, opts.objects ?? null) : null;
  if (snapKey) await c.query("UPDATE ai_events SET snapshot_object_key = $2 WHERE id = $1", [eventDbId, snapKey]);

  const dedup = `${cam.id}:${rule.id}`;
  // Serialise episodes per camera+rule so two simultaneous events cannot open two alerts.
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('alert:' || $1, 0))", [dedup]);
  const open = (await c.query(
    `SELECT id, last_seen_at FROM alerts WHERE dedup_key = $1 AND status IN ('open', 'notified', 'acknowledged', 'under_review')`, [dedup])).rows[0];

  let alertId: string;
  let created = false;
  const quietTooLong = open && ev.frameTs.getTime() - new Date(open.last_seen_at).getTime() > opts.groupingMinutes * 60_000;
  if (open && !quietTooLong) {
    alertId = open.id;
    await c.query(
      `UPDATE alerts SET event_count = event_count + 1, last_seen_at = greatest(last_seen_at, $2),
              max_confidence = greatest(max_confidence, $3),
              snapshot_object_key = coalesce(snapshot_object_key, $4)
       WHERE id = $1`, [alertId, ev.frameTs, confidence, snapKey]);
  } else {
    if (open) {
      // Detach the quiet episode (its status is untouched) so a new one can start.
      await c.query("UPDATE alerts SET dedup_key = dedup_key || ':' || id::text WHERE id = $1", [open.id]);
    }
    const title = `${alertLabel(rule.detection_type, ev.label) ?? rule.name}: ${cam.name}`;
    alertId = (await c.query(
      `INSERT INTO alerts (tenant_id, camera_id, branch_id, rule_id, detection_type, priority, title, description,
                           first_seen_at, last_seen_at, max_confidence, snapshot_object_key, dedup_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12) RETURNING id`,
      [cam.tenant_id, cam.id, cam.branch_id, rule.id, rule.detection_type, rule.priority, title.slice(0, 200),
       `${rule.name}. ${ev.message}`.slice(0, 1000), ev.frameTs, confidence, snapKey, dedup])).rows[0].id;
    created = true;
  }
  await c.query("UPDATE ai_events SET alert_id = $2 WHERE id = $1", [eventDbId, alertId]);

  const clip = created ? await requestClip(c, { tenantId: cam.tenant_id, alertId, eventId: eventDbId }) : null;
  const notified = created ? await notify(c, cam, rule, alertId, ev, opts) : 0;
  if (notified) await c.query("UPDATE alerts SET status = 'notified' WHERE id = $1 AND status = 'open'", [alertId]);
  return { duplicate: false, alertId, newAlert: created, notified, clipId: clip?.id ?? null };
}

async function notify(c: pg.PoolClient, cam: CameraRow, rule: RuleRow, alertId: string, ev: EventInput,
                      opts: { emailAllowed: boolean; appOrigin: string }): Promise<number> {
  const users = (await c.query(
    `SELECT u.id, u.email, u.full_name, u.alert_email_min_priority FROM tenant_users u
     WHERE u.tenant_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL
       AND (u.role = 'client_admin' OR u.extra_permissions ? 'cameras.manage'
            OR EXISTS (SELECT 1 FROM user_visible_cameras g WHERE g.user_id = u.id AND g.camera_id = $2))`,
    [cam.tenant_id, cam.id])).rows as { id: string; email: string; full_name: string; alert_email_min_priority: string }[];

  const when = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, dateStyle: "medium", timeStyle: "medium" }).format(ev.frameTs);
  const label = alertLabel(rule.detection_type, ev.label) ?? rule.name;
  const subject = `[Lensmon AI] ${rule.priority[0]!.toUpperCase()}${rule.priority.slice(1)}: ${label} at ${cam.name} (${cam.branch_name})`;
  const body = [
    `${ev.message}`, "",
    `Camera: ${cam.name}`, `Branch: ${cam.branch_name}`, `Rule: ${rule.name}`, `Time: ${when} (IST)`,
    `Priority: ${rule.priority}`, "",
    `Open the alert: ${opts.appOrigin}/app/alerts/${alertId}`, "",
    "This alert was raised automatically by AI analysis and may be wrong. Please check the snapshot or live view before acting.",
  ].join("\n");
  const wantsEmail = opts.emailAllowed && rule.notify_channels.includes("email");
  let n = 0;
  for (const u of users) {
    await c.query(
      `INSERT INTO notifications (tenant_id, user_id, alert_id, channel, template, subject, body, status, sent_at, dedup_key)
       VALUES ($1, $2, $3, 'in_app', 'alert.new', $4, $5, 'sent', now(), $6) ON CONFLICT DO NOTHING`,
      [cam.tenant_id, u.id, alertId, `${label}: ${cam.name}`, ev.message.slice(0, 500), `alert:${alertId}:in_app:${u.id}`]);
    n++;
    const min = u.alert_email_min_priority;
    if (wantsEmail && min !== "none" && PRIORITY_RANK[rule.priority]! <= PRIORITY_RANK[min]!) {
      await c.query(
        `INSERT INTO notifications (tenant_id, user_id, alert_id, channel, template, recipient, subject, body, status, next_retry_at, dedup_key)
         VALUES ($1, $2, $3, 'email', 'alert.new', $4, $5, $6, 'pending', now(), $7) ON CONFLICT DO NOTHING`,
        [cam.tenant_id, u.id, alertId, u.email, subject, body, `alert:${alertId}:email:${u.id}`]);
    }
  }
  if (n) await c.query("INSERT INTO alert_actions (tenant_id, alert_id, action, note) VALUES ($1, $2, 'notified', $3)",
    [cam.tenant_id, alertId, `${n} user${n === 1 ? "" : "s"} notified`]);
  return n;
}

/** Short reference people can read out and search for: the start of the alert's id. */
export const alertRef = (id: string) => `AL-${id.slice(0, 8).toUpperCase()}`;

type Person = { id: string; email: string; alert_email_min_priority: string };
/** Tells named people about one alert, in the app and (when the plan has email and they did not turn it off) by email. */
async function tell(c: pg.PoolClient, tenantId: string, alertId: string, people: Person[], m: { template: string; key: string; subject: string; body: string; email: boolean; appOrigin: string }) {
  for (const u of people) {
    await c.query(
      `INSERT INTO notifications (tenant_id, user_id, alert_id, channel, template, subject, body, status, sent_at, dedup_key)
       VALUES ($1, $2, $3, 'in_app', $4, $5, $6, 'sent', now(), $7) ON CONFLICT DO NOTHING`,
      [tenantId, u.id, alertId, m.template, m.subject, m.body.slice(0, 500), `${m.key}:in_app:${u.id}`]);
    if (m.email && u.alert_email_min_priority !== "none") {
      await c.query(
        `INSERT INTO notifications (tenant_id, user_id, alert_id, channel, template, recipient, subject, body, status, next_retry_at, dedup_key)
         VALUES ($1, $2, $3, 'email', $4, $5, $6, $7, 'pending', now(), $8) ON CONFLICT DO NOTHING`,
        [tenantId, u.id, alertId, m.template, u.email, `[Lensmon AI] ${m.subject}`, `${m.body}\n\nOpen the alert: ${m.appOrigin}/app/alerts/${alertId}`, `${m.key}:email:${u.id}`]);
    }
  }
}

/** People who may work on alerts of this camera: they can manage alerts and can see the camera. */
export async function assignablePeople(c: pg.PoolClient, cameraId: string): Promise<(Person & { full_name: string })[]> {
  return (await c.query(
    `SELECT u.id, u.full_name, u.email, u.alert_email_min_priority FROM tenant_users u
     WHERE u.status = 'active' AND u.deleted_at IS NULL
       AND (u.role = 'client_admin' OR (u.role = 'client_viewer' AND u.extra_permissions ? 'alerts.manage'
            AND (u.extra_permissions ? 'cameras.manage' OR EXISTS (SELECT 1 FROM user_visible_cameras g WHERE g.user_id = u.id AND g.camera_id = $1))))
     ORDER BY u.full_name`, [cameraId])).rows;
}

/** Sets or clears the responsible person and tells them, unless they took it themselves. Returns null when the person may not have it. */
export async function assignAlert(c: pg.PoolClient, o: { tenantId: string; alertId: string; cameraId: string; title: string; assigneeId: string | null; by: { id: string; name: string }; email: boolean; appOrigin: string }) {
  const person = o.assigneeId ? (await assignablePeople(c, o.cameraId)).find((p) => p.id === o.assigneeId) : undefined;
  if (o.assigneeId && !person) return null;
  await c.query("UPDATE alerts SET assigned_to = $2, assigned_at = CASE WHEN $2::uuid IS NULL THEN NULL ELSE now() END WHERE id = $1", [o.alertId, o.assigneeId]);
  if (person && person.id !== o.by.id) {
    await tell(c, o.tenantId, o.alertId, [person], { template: "alert.assigned", key: `alert:${o.alertId}:assigned:${randomUUID()}`, subject: `Assigned to you: ${o.title}`,
      body: `${o.by.name} asked you to handle this alert.`, email: o.email, appOrigin: o.appOrigin });
  }
  return { name: person?.full_name ?? null };
}

/** Runs in the alert's tenant context. False when someone reacted in the meantime. */
export async function escalateAlert(c: pg.PoolClient, tenantId: string, alertId: string, o: { email: boolean; appOrigin: string }): Promise<boolean> {
  const al = (await c.query(
    `UPDATE alerts SET escalated_at = now() WHERE id = $1 AND status IN ('open', 'notified') AND escalated_at IS NULL
     RETURNING title, priority, description, assigned_to, floor(extract(epoch FROM now() - created_at) / 60)::int AS waiting`, [alertId])).rows[0];
  if (!al) return false;
  const people = (await c.query(
    `SELECT id, email, alert_email_min_priority FROM tenant_users WHERE status = 'active' AND deleted_at IS NULL AND (role = 'client_admin' OR id = $1)`, [al.assigned_to])).rows as Person[];
  await tell(c, tenantId, alertId, people, { template: "alert.escalated", key: `alert:${alertId}:escalated`, subject: `Nobody has reacted: ${al.title}`,
    body: `This ${al.priority} alert has waited ${al.waiting} minutes. ${al.description ?? ""}`.trim(), email: o.email, appOrigin: o.appOrigin });
  await c.query("INSERT INTO alert_actions (tenant_id, alert_id, action, note) VALUES ($1, $2, 'escalated', $3)",
    [tenantId, alertId, `No reaction after ${al.waiting} minutes. ${people.length} ${people.length === 1 ? "person" : "people"} told again`]);
  return true;
}
