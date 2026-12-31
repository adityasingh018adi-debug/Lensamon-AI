/** Collects training photos (run by the worker once a minute) for companies that turned it on. */
import { SYSTEM_CONTEXT } from "../db.js";
import type { Detect } from "../ai/check.js";
import { storeSnapshot } from "../alerts/service.js";
import { cropJpeg, jpegSize, KEEP_DAYS, MAX_SAMPLES, MAX_UNLABELLED, pickPeople } from "../hygiene/training.js";
import { takePicture, type CaptureDeps } from "./hygiene.js";

type Result = "saved" | "nobody" | "too_small" | "no_video" | "no_ai";

export async function collectTraining(d: CaptureDeps & { detect: Detect | null }, now = new Date(), batch = 4): Promise<{ cameras: number; saved: number }> {
  const out = { cameras: 0, saved: 0 };
  if (!d.gateway.enabled || !d.detect) return out;
  const rows = (await d.db.tx(SYSTEM_CONTEXT, (c) => c.query(`
    UPDATE training_cameras tc SET next_try_at = $1::timestamptz + make_interval(mins => s.every_min), last_try_at = $1
    FROM training_settings s, cameras cam
    WHERE s.tenant_id = tc.tenant_id AND cam.id = tc.camera_id AND (tc.tenant_id, tc.camera_id) IN (
      SELECT x.tenant_id, x.camera_id FROM training_cameras x
      JOIN training_settings ts ON ts.tenant_id = x.tenant_id AND ts.is_active
      JOIN cameras xc ON xc.id = x.camera_id AND xc.deleted_at IS NULL
      JOIN tenants t ON t.id = x.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
      JOIN current_subscriptions sub ON sub.tenant_id = x.tenant_id AND sub.effective_status IN ('active', 'trialing', 'past_due')
      WHERE x.next_try_at <= $1 AND ($1::timestamptz AT TIME ZONE 'Asia/Kolkata')::time BETWEEN ts.start_time AND ts.end_time
        AND (SELECT count(*) FROM training_samples p WHERE p.tenant_id = x.tenant_id) < $2
        AND (SELECT count(*) FROM training_samples p WHERE p.tenant_id = x.tenant_id AND p.labelled_at IS NULL) < $3
      ORDER BY x.next_try_at LIMIT $4 FOR UPDATE OF x SKIP LOCKED)
    RETURNING tc.tenant_id, tc.camera_id, cam.connection_mode, cam.rtsp_sub_path IS NOT NULL AS has_sub`,
    [now, MAX_SAMPLES, MAX_UNLABELLED, batch]))).rows;

  for (const r of rows) {
    out.cameras++;
    let result: Result = "no_video";
    try {
      const { jpeg } = await takePicture(d, r);
      result = "no_ai";
      const dets = await d.detect(jpeg);
      const size = jpegSize(jpeg);
      if (!size) throw new Error("unreadable picture");
      const { crops, tooSmall } = pickPeople(dets, size);
      result = crops.length ? "saved" : tooSmall ? "too_small" : "nobody";
      const cuts = await Promise.all(crops.map(async (crop) => ({ crop, jpeg: await cropJpeg(jpeg, crop) })));
      await d.db.tx({ tenantId: r.tenant_id, userId: null, isPlatformAdmin: false }, async (c) => {
        // Turned off, or the camera was removed, while the picture was being taken: keep nothing. The lock
        // makes "delete all" wait for this, or this wait for it.
        const on = await c.query(`SELECT 1 FROM training_settings s JOIN training_cameras tc ON tc.tenant_id = s.tenant_id AND tc.camera_id = $1
          WHERE s.is_active FOR SHARE OF s`, [r.camera_id]);
        if (!on.rowCount) return;
        for (const x of cuts) {
          const key = await storeSnapshot(c, r.tenant_id, r.camera_id, x.jpeg, KEEP_DAYS, d.objects, "training");
          await c.query("INSERT INTO training_samples (tenant_id, camera_id, media_key, taken_at, person_px) VALUES ($1, $2, $3, $4, $5)",
            [r.tenant_id, r.camera_id, key, now, x.crop.personPx]);
          out.saved++;
        }
      });
    } catch (e) {
      if (result === "saved") result = "no_ai";
      d.log.warn({ camera: r.camera_id, result, err: (e as Error).message }, "training photo failed");
    }
    await d.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE training_cameras SET last_result = $2 WHERE camera_id = $1", [r.camera_id, result]));
  }
  return out;
}
