/**
 * Kitchen hygiene jobs (run by the worker):
 *  - plan: creates a photo row for each scheduled time that has arrived. A time that passed while the
 *    worker was down is recorded as "not taken", never replaced by a later photo;
 *  - capture: takes the photos from the media gateway, up to 3 tries;
 *  - reminders: temperature readings that are 30 minutes overdue, and a morning summary of yesterday.
 */
import type { Db } from "../db.js";
import { SYSTEM_CONTEXT } from "../db.js";
import type { Gateway } from "../media/gateway.js";
import { streamPath } from "../media/gateway.js";
import { storeSnapshot } from "../alerts/service.js";
import type { ObjectStore } from "../storage/objects.js";
import type { Grab } from "../hygiene/capture.js";
import { GRACE_MIN, hygieneDay, hygieneRecipients, notifyInApp, photoDays } from "../hygiene/service.js";
import { istDay } from "./rollup.js";

const MAX_TRIES = 3;
/** A scheduled photo taken later than this would not show the kitchen at the planned time. */
export const PHOTO_WINDOW_MIN = 15;
type Logger = { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };
export type CaptureDeps = { db: Db; gateway: Gateway; objects: ObjectStore | null; grab: Grab; log: Logger;
  rtspUrl: string; user: string; password: string; mainWaitMs?: number };

export async function planPhotos(db: Db, now = new Date()): Promise<number> {
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    // A crash can leave a photo claimed for the last time; close it.
    await c.query("UPDATE hygiene_photos SET status = 'failed', error = coalesce(error, 'The photo could not be taken.') WHERE status = 'pending' AND attempts >= $1 AND next_try_at < now()", [MAX_TRIES]);
    return (await c.query(`
      INSERT INTO hygiene_photos (tenant_id, camera_id, source, due_at, status, error)
      SELECT s.tenant_id, s.camera_id, 'scheduled', d.due_at,
             CASE WHEN d.due_at < $1::timestamptz - make_interval(mins => $2) THEN 'failed' ELSE 'pending' END,
             CASE WHEN d.due_at < $1::timestamptz - make_interval(mins => $2) THEN 'Lensmon was not running at this time.' END
      FROM hygiene_photo_schedules s
      JOIN cameras cam ON cam.id = s.camera_id AND cam.deleted_at IS NULL
      JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
      JOIN current_subscriptions sub ON sub.tenant_id = s.tenant_id AND sub.effective_status IN ('active', 'trialing', 'past_due')
      CROSS JOIN LATERAL unnest(ARRAY[$3::date, $3::date - 1]) AS dd(day)
      CROSS JOIN LATERAL unnest(s.times) AS sl(slot)
      CROSS JOIN LATERAL (SELECT (dd.day + sl.slot) AT TIME ZONE 'Asia/Kolkata' AS due_at) d
      WHERE s.is_active AND extract(isodow FROM dd.day) = ANY (s.days)
        AND d.due_at <= $1 AND d.due_at > $1::timestamptz - interval '24 hours' AND d.due_at >= s.active_from
      ON CONFLICT (tenant_id, camera_id, due_at) WHERE source = 'scheduled' DO NOTHING`, [now, PHOTO_WINDOW_MIN, istDay(now)])).rowCount ?? 0;
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One still picture from a camera, in full quality when the camera can send it. */
export async function takePicture(d: CaptureDeps, r: { camera_id: string; connection_mode: string; has_sub: boolean }): Promise<{ jpeg: Buffer; stream: "main" | "sub" }> {
  const url = (path: string) => `${d.rtspUrl.replace("://", `://${encodeURIComponent(d.user)}:${encodeURIComponent(d.password)}@`).replace(/\/$/, "")}/${path}`;
  let stream: "main" | "sub" = "main";
  if (r.connection_mode === "edge") {
    // The site's Edge device sends full quality only when asked. Ask, wait, and fall back to the sub-stream.
    await d.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE cameras SET main_wanted_until = greatest(main_wanted_until, now() + interval '90 seconds') WHERE id = $1", [r.camera_id]));
    const until = Date.now() + (d.mainWaitMs ?? 25_000);
    let ready = false;
    while (!(ready = !!(await d.gateway.getPath(streamPath(r.camera_id, "main")).catch(() => null))?.online) && Date.now() < until) await sleep(1500);
    if (!ready && r.has_sub) stream = "sub";
  }
  let jpeg: Buffer;
  try { jpeg = await d.grab(url(streamPath(r.camera_id, stream)), 25_000); }
  catch (e) {
    if (stream === "sub" || !r.has_sub) throw e;
    stream = "sub";
    jpeg = await d.grab(url(streamPath(r.camera_id, "sub")), 25_000);
  }
  return { jpeg, stream };
}

export async function captureDue(d: CaptureDeps, batch = 24, parallel = 2): Promise<{ captured: number; failed: number }> {
  const out = { captured: 0, failed: 0 };
  if (!d.gateway.enabled) return out;
  const rows = (await d.db.tx(SYSTEM_CONTEXT, (c) => c.query(`
    UPDATE hygiene_photos p SET attempts = attempts + 1, next_try_at = now() + interval '4 minutes'
    FROM cameras cam
    WHERE cam.id = p.camera_id AND p.id IN (SELECT id FROM hygiene_photos WHERE status = 'pending' AND next_try_at <= now() AND attempts < $1
      ORDER BY due_at LIMIT $2 FOR UPDATE SKIP LOCKED)
    RETURNING p.id, p.tenant_id, p.camera_id, p.due_at, p.source, p.attempts, cam.connection_mode, cam.rtsp_sub_path IS NOT NULL AS has_sub, cam.deleted_at`,
    [MAX_TRIES, batch]))).rows;

  const one = async (r: (typeof rows)[number]) => {
    try {
      if (r.deleted_at) throw new Error("camera deleted");
      const { jpeg, stream } = await takePicture(d, r);
      const takenAt = new Date();
      await d.db.tx({ tenantId: r.tenant_id, userId: null, isPlatformAdmin: false }, async (c) => {
        const key = await storeSnapshot(c, r.tenant_id, r.camera_id, jpeg, await photoDays(c, r.tenant_id), d.objects);
        await c.query("UPDATE hygiene_photos SET status = 'captured', captured_at = $2, stream = $3, media_key = $4, error = NULL WHERE id = $1 AND status = 'pending'", [r.id, takenAt, stream, key]);
      });
      out.captured++;
    } catch (e) {
      const tooLate = r.source === "scheduled" && Date.now() > new Date(r.due_at).getTime() + PHOTO_WINDOW_MIN * 60_000;
      const last = r.attempts >= MAX_TRIES || tooLate || !!r.deleted_at;
      d.log.warn({ photo: r.id, camera: r.camera_id, attempt: r.attempts, last, err: (e as Error).message }, "hygiene photo failed");
      await d.db.tx(SYSTEM_CONTEXT, (c) => c.query(
        "UPDATE hygiene_photos SET status = $2, error = $3, next_try_at = now() + interval '1 minute' WHERE id = $1 AND status = 'pending'",
        [r.id, last ? "failed" : "pending", "The camera was not sending video."]));
      if (last) out.failed++;
    }
  };
  const todo = [...rows];
  await Promise.all(Array.from({ length: parallel }, async () => { for (let r = todo.shift(); r; r = todo.shift()) await one(r); }));
  return out;
}

/** In-app reminder for each planned temperature reading that is overdue (once per reading and person). */
export async function remindMissedTemperatures(db: Db, now = new Date()): Promise<number> {
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    const missed = (await c.query(`
      SELECT t.id, t.tenant_id, t.branch_id, t.name, b.name AS branch, dd.day::text AS day, to_char(sl.slot, 'HH24:MI') AS slot
      FROM hygiene_temperature_points t JOIN branches b ON b.id = t.branch_id
      JOIN tenants tn ON tn.id = t.tenant_id AND tn.status = 'active' AND tn.deleted_at IS NULL
      CROSS JOIN LATERAL unnest(ARRAY[$2::date, $2::date - 1]) AS dd(day)
      CROSS JOIN LATERAL unnest(t.times) AS sl(slot)
      CROSS JOIN LATERAL (SELECT (dd.day + sl.slot) AT TIME ZONE 'Asia/Kolkata' AS due_at) d
      WHERE t.deleted_at IS NULL AND t.created_at <= d.due_at
        AND d.due_at + make_interval(mins => $3) < $1 AND d.due_at > $1::timestamptz - interval '3 hours'
        AND NOT EXISTS (SELECT 1 FROM hygiene_temperature_logs l WHERE l.point_id = t.id AND l.day = dd.day AND l.slot = sl.slot)`,
      [now, istDay(now), GRACE_MIN])).rows;
    let n = 0;
    for (const m of missed) {
      for (const u of await hygieneRecipients(c, m.tenant_id, m.branch_id)) {
        n += await notifyInApp(c, m.tenant_id, u.id, "hygiene.temperature_missed", `Temperature not recorded: ${m.name}`,
          `The ${m.slot} reading for ${m.name} (${m.branch}) has not been recorded.`, `hyg:missed:${m.id}:${m.day}:${m.slot}`);
      }
    }
    return n;
  });
}

/** From 7 am India time: one in-app summary of yesterday for each Client Admin whose company uses Kitchen hygiene. */
export async function sendDailySummaries(db: Db, now = new Date()): Promise<number> {
  if (new Date(now.getTime() + 5.5 * 3600_000).getUTCHours() < 7) return 0;
  const day = istDay(now, -1);
  const tenants = (await db.tx(SYSTEM_CONTEXT, (c) => c.query(`
    SELECT t.id FROM tenants t WHERE t.status = 'active' AND t.deleted_at IS NULL
      AND (EXISTS (SELECT 1 FROM hygiene_photo_schedules s WHERE s.tenant_id = t.id)
        OR EXISTS (SELECT 1 FROM hygiene_checklist_items i WHERE i.tenant_id = t.id)
        OR EXISTS (SELECT 1 FROM hygiene_temperature_points p WHERE p.tenant_id = t.id))
      AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.tenant_id = t.id AND n.dedup_key LIKE 'hyg:day:' || $1 || ':%')`, [day]))).rows;
  let n = 0;
  for (const t of tenants) {
    n += await db.tx({ tenantId: t.id, userId: null, isPlatformAdmin: false }, async (c) => {
      const { photos: p, checklist: k, temperatures: m } = (await hygieneDay(c, { day, branchId: null, viewerUserId: null }, now)).summary;
      if (!p.taken && !p.failed && !k.total && !m.readings && !m.missed) return 0;
      const problems = p.problem + k.problem + m.breach, missed = k.missed + m.missed + p.failed;
      const admins = (await c.query("SELECT id FROM tenant_users WHERE role = 'client_admin' AND status = 'active' AND deleted_at IS NULL")).rows;
      let sent = 0;
      for (const u of admins) {
        sent += await notifyInApp(c, t.id, u.id, "hygiene.daily_report", `Kitchen report: ${problems} problem${problems === 1 ? "" : "s"}, ${missed} missed`,
          `Checklist ${k.done} of ${k.total} done, ${m.breach} temperatures outside the limit, ${p.unreviewed} photos not checked yet.`, `hyg:day:${day}`);
      }
      return sent;
    });
  }
  return n;
}
