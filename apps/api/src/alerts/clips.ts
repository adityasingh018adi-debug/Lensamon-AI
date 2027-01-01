/**
 * Ten-second evidence clips: 5 seconds before and 5 seconds after an alert.
 *
 * The AI service holds about a minute of each camera's video in memory. When an event opens a new alert, a
 * `waiting` clip row is made in the same transaction and its id goes back to the AI service, which cuts the clip and
 * sends it here. Every clip therefore belongs to one alert, and its customer, camera and location are copied
 * from that alert by this server, never taken from the sender.
 */
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { SYSTEM_CONTEXT, type Db } from "../db.js";
import type { ObjectStore } from "../storage/objects.js";

export const CLIP_DAYS = [1, 3, 7, 30] as const;
/** Per company and day, so one badly set rule cannot fill the disk. */
export const CLIPS_PER_DAY = 200;
export const MAX_CLIP_BYTES = 12 * 1024 * 1024;
const GIVE_UP_MIN = 5;

export async function clipSettings(c: pg.PoolClient): Promise<{ on: boolean; days: number }> {
  const s = (await c.query("SELECT clips_on, clip_days FROM evidence_settings")).rows[0];
  return { on: s?.clips_on ?? true, days: s?.clip_days ?? 1 };
}

/** Called when an event opened a new alert, in the same transaction. */
export async function requestClip(c: pg.PoolClient, a: { tenantId: string; alertId: string; eventId: string }): Promise<{ id: string | null }> {
  if (!(await clipSettings(c)).on) return { id: null };
  const r = await c.query(`
    INSERT INTO event_clips (tenant_id, camera_id, branch_id, alert_id, event_id, detection_type, label, confidence, event_at)
    SELECT al.tenant_id, al.camera_id, al.branch_id, al.id, e.id, al.detection_type, e.label, e.confidence, e.frame_ts
    FROM alerts al JOIN ai_events e ON e.id = $2 WHERE al.id = $1
      AND (SELECT count(*) FROM event_clips x WHERE x.created_at > now() - interval '24 hours') < $3
    ON CONFLICT DO NOTHING RETURNING id`, [a.alertId, a.eventId, CLIPS_PER_DAY]);
  return { id: r.rows[0]?.id ?? null };
}

/** The AI service did not get our answer and sent the event again: tell it the same clip id. */
export async function waitingClip(c: pg.PoolClient, clientEventId: string): Promise<string | null> {
  return (await c.query("SELECT k.id FROM event_clips k JOIN ai_events e ON e.id = k.event_id WHERE e.client_event_id = $1 AND k.status = 'waiting'", [clientEventId])).rows[0]?.id ?? null;
}

export const isMp4 = (b: Buffer) => b.length > 1000 && b.subarray(4, 8).toString("latin1") === "ftyp";

export async function saveClip(db: Db, objects: ObjectStore | null, id: string, video: Buffer, at: { startedAt: Date; seconds: number }): Promise<"saved" | "gone"> {
  const owner = await db.tx(SYSTEM_CONTEXT, async (c) => (await c.query("SELECT tenant_id FROM event_clips WHERE id = $1", [id])).rows[0]?.tenant_id as string | undefined);
  if (!owner) return "gone";
  return db.tx({ tenantId: owner, userId: null, isPlatformAdmin: false }, async (c) => {
    const k = (await c.query(`SELECT k.camera_id, k.status FROM event_clips k JOIN cameras cam ON cam.id = k.camera_id AND cam.deleted_at IS NULL WHERE k.id = $1 FOR UPDATE OF k`, [id])).rows[0];
    if (!k) return "gone";
    if (k.status === "ready") return "saved";       // sent twice
    const { days } = await clipSettings(c);
    const file = randomUUID(), key = `clips/${file}.mp4`, objectKey = objects ? `tenants/${owner}/clips/${file}.mp4` : null;
    if (objects) await objects.put(objectKey!, video, "video/mp4");
    await c.query(`INSERT INTO media_objects (key, tenant_id, camera_id, kind, content_type, storage, object_key, data, bytes, expires_at)
      SELECT $1, k.tenant_id, k.camera_id, 'clip', 'video/mp4', $2, $3, $4, $5, now() + make_interval(days => $6) FROM event_clips k WHERE k.id = $7`,
      [key, objects ? "s3" : "db", objectKey, objects ? null : video, video.length, days, id]);
    await c.query("UPDATE event_clips SET status = 'ready', reason = NULL, media_key = $2, started_at = $3, seconds = $4, sha256 = $5 WHERE id = $1",
      [id, key, at.startedAt, at.seconds.toFixed(2), createHash("sha256").update(video).digest("hex")]);
    return "saved";
  });
}

export const failClip = (db: Db, id: string, reason: string) => db.tx(SYSTEM_CONTEXT, async (c) => {
  await c.query("UPDATE event_clips SET status = 'failed', reason = $2 WHERE id = $1 AND status = 'waiting'", [id, reason.slice(0, 200)]);
});

/** A restart of the AI service loses the video in its memory; its clips will never come. */
export const giveUpClips = (db: Db) => db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
  "UPDATE event_clips SET status = 'failed', reason = 'The clip did not arrive in time' WHERE status = 'waiting' AND created_at < now() - make_interval(mins => $1)", [GIVE_UP_MIN])).rowCount ?? 0);

/** What a page shows about a clip. A ready clip whose video was deleted by the retention time is "deleted". */
export const CLIP_SQL = `CASE WHEN k.id IS NULL THEN NULL ELSE json_build_object('id', k.id, 'reason', k.reason, 'seconds', k.seconds::float, 'startedAt', k.started_at, 'eventAt', k.event_at, 'sha256', k.sha256,
  'expiresAt', km.expires_at, 'bytes', km.bytes, 'status', CASE WHEN k.status = 'ready' AND km.key IS NULL THEN 'deleted' ELSE k.status END) END`;
export const CLIP_JOIN = "LEFT JOIN event_clips k ON k.alert_id = al.id LEFT JOIN media_objects km ON km.key = k.media_key AND km.expires_at > now()";

/** "bytes=0-" and friends. Null: no range asked. False: a range this file does not have. */
export function parseRange(h: string | undefined, size: number): { start: number; end: number } | null | false {
  const m = /^bytes=(\d*)-(\d*)$/.exec(h?.trim() ?? "");
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2])), end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start < size && start <= end ? { start, end } : false;
}
