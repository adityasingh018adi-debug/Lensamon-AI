/** Picture quality of cameras: stores what the AI service measured, and measures a photo now and then for cameras AI does not watch. */
import type pg from "pg";
import { z } from "zod";
import { SYSTEM_CONTEXT } from "../db.js";
import { streamPath } from "../media/gateway.js";
import { takePicture, type CaptureDeps } from "../workers/hygiene.js";

export const ISSUES = ["dark", "overexposed", "low_contrast", "blurry", "covered", "obstructed", "moved", "unstable"] as const;
/** Older than this says nothing about now. */
export const FRESH_MIN = 120;
const PHOTO_EVERY_MIN = 30;
const share = z.number().min(0).max(1);
const size = z.number().int().min(1).max(20_000);

export const qualitySchema = z.object({
  width: size, height: size, brightness: z.number().min(0).max(255), dark: share, bright: share, sharpness: z.number().min(0).max(1e9), contrast: z.number().min(0).max(255),
  mono: z.boolean(), frameShare: share.nullable(), personPx: size.nullable(), issues: z.array(z.enum(ISSUES)).max(8),
});
export type Quality = z.infer<typeof qualitySchema>;

export async function saveQuality(c: pg.PoolClient, cameraId: string, q: Quality, source: "video" | "photo") {
  await c.query(`
    INSERT INTO camera_quality AS old (camera_id, tenant_id, source, measured_at, width, height, brightness, dark_share, bright_share, sharpness, contrast, frame_share, night_mode, person_px, issues, problem_since)
    SELECT id, tenant_id, $2, now(), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, CASE WHEN cardinality($13::text[]) > 0 THEN now() END FROM cameras WHERE id = $1 AND deleted_at IS NULL
    ON CONFLICT (camera_id) DO UPDATE SET source = EXCLUDED.source, tried_at = now(), measured_at = now(), width = EXCLUDED.width, height = EXCLUDED.height, brightness = EXCLUDED.brightness,
      dark_share = EXCLUDED.dark_share, bright_share = EXCLUDED.bright_share, sharpness = EXCLUDED.sharpness, contrast = EXCLUDED.contrast, frame_share = EXCLUDED.frame_share,
      night_mode = EXCLUDED.night_mode, person_px = coalesce(EXCLUDED.person_px, old.person_px), issues = EXCLUDED.issues,
      problem_since = CASE WHEN cardinality(EXCLUDED.issues) > 0 THEN coalesce(old.problem_since, now()) END`,
    [cameraId, source, q.width, q.height, q.brightness, q.dark, q.bright, q.sharpness, q.contrast, q.frameShare, q.mono, q.personPx, q.issues]);
}

export type JudgeQuality = (jpeg: Buffer) => Promise<Quality>;
export const createJudgeQuality = (url: string | undefined, token: string | undefined): JudgeQuality | null => (!url || !token ? null : async (jpeg) => {
  const r = await fetch(`${url.replace(/\/$/, "")}/v1/quality`, { method: "POST", body: new Uint8Array(jpeg), headers: { authorization: `Bearer ${token}`, "content-type": "image/jpeg" }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`AI service answered ${r.status}`);
  return qualitySchema.parse(await r.json());
});

/** Online cameras without a recent measurement (AI is off there). The photo is measured and thrown away. */
export async function measureQuality(d: CaptureDeps & { judge: JudgeQuality | null }, batch = 4): Promise<{ measured: number; failed: number }> {
  const out = { measured: 0, failed: 0 };
  if (!d.gateway.enabled || !d.judge) return out;
  const cams = await d.db.tx(SYSTEM_CONTEXT, async (c) => {
    const due = (await c.query(`
      SELECT cam.id, cam.tenant_id, cam.connection_mode, cam.rtsp_sub_path IS NOT NULL AS has_sub
      FROM cameras cam JOIN tenants t ON t.id = cam.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
      JOIN current_subscriptions s ON s.tenant_id = cam.tenant_id AND s.effective_status IN ('active', 'trialing', 'past_due')
      LEFT JOIN camera_quality q ON q.camera_id = cam.id
      WHERE cam.deleted_at IS NULL AND cam.status = 'online' AND (q.tried_at IS NULL OR q.tried_at < now() - make_interval(mins => $1))
      ORDER BY q.tried_at NULLS FIRST LIMIT $2`, [PHOTO_EVERY_MIN, batch])).rows;
    for (const x of due) await c.query("INSERT INTO camera_quality (camera_id, tenant_id) VALUES ($1, $2) ON CONFLICT (camera_id) DO UPDATE SET tried_at = now()", [x.id, x.tenant_id]);
    return due;
  });
  for (const cam of cams) {
    try {
      const login = `${encodeURIComponent(d.user)}:${encodeURIComponent(d.password)}`;
      const jpeg = cam.has_sub ? await d.grab(`${d.rtspUrl.replace("://", `://${login}@`).replace(/\/$/, "")}/${streamPath(cam.id, "sub")}`, 20_000)
        : (await takePicture(d, { camera_id: cam.id, connection_mode: cam.connection_mode, has_sub: false })).jpeg;
      const q = await d.judge(jpeg);
      await d.db.tx(SYSTEM_CONTEXT, (c) => saveQuality(c, cam.id, q, "photo"));
      out.measured++;
    } catch (e) {
      out.failed++;
      d.log.warn({ camera: cam.id, err: (e as Error).message }, "picture quality not measured");
    }
  }
  return out;
}
