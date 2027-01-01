/**
 * All-camera monitoring: counts, picture quality, what AI can honestly do on each camera, evidence clips and the
 * camera's own picture settings. Tenant comes only from the session; RLS scopes every query, and people without camera
 * management see only the cameras they were given.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { dbContext, requireAuth, requireTenantPermission, type Auth } from "../auth/context.js";
import { capability, DETECTION_NAME, DETECTIONS, detectionsOf, type CapInput, type Detection } from "../ai/capability.js";
import { tenantAiPlan } from "../ai/plan.js";
import { CLIP_DAYS, CLIP_JOIN, CLIP_SQL, clipSettings, parseRange } from "../alerts/clips.js";
import { parseResolution } from "../ai/modules.js";
import { cameraImaging, imagingChange, type ImagingChange, type ImagingResult } from "../cameras/imaging.js";
import { FRESH_MIN } from "../cameras/quality.js";
import { loadCredentials, type CameraRow } from "../cameras/service.js";
import { audit } from "../lib/audit.js";
import { conflict, forbidden, HttpError, notFound } from "../lib/errors.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const OPEN = "('open', 'notified', 'acknowledged', 'under_review')";
/** Agents from this version on can change camera settings. */
export const CONTROLS_AGENT = [1, 1];
const EDGE_WAIT_SEC = 60, LOGIN_PAUSE_HOURS = 6, LOW_HEIGHT = 480;

export function agentCanControl(v: string | null): boolean {
  const [a = 0, b = 0] = (v ?? "").split(".").map(Number);
  return a > CONTROLS_AGENT[0]! || (a === CONTROLS_AGENT[0] && b >= CONTROLS_AGENT[1]!);
}

export default async function monitoringRoutes(app: FastifyInstance) {
  const { db, vault, cameraNet } = app.deps;

  app.addHook("preHandler", async (req) => {
    const a = requireAuth(req);
    if (!a.tenantId || a.role === "super_admin") throw forbidden("This area is only available inside a client account");
  });
  const meta = (req: FastifyRequest, a: Auth) => ({ tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null });
  // a.userId comes from the server-side session, never from input.
  const visible = (a: Auth, col: string) => (!a.permissions.has("cameras.manage") ? `AND ${col} IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = '${a.userId}'::uuid)` : "");

  async function cameras(c: pg.PoolClient, a: Auth, id: string | null = null) {
    const plan = await tenantAiPlan(c);
    const rows = (await c.query(`
      SELECT cam.id, cam.name, b.name AS branch, cam.location, cam.status, cam.connection_mode, cam.ai_enabled, cam.ai_status, cam.ai_status_message, cam.ai_last_seen_at, cam.resolution, cam.rtsp_sub_path IS NOT NULL AS has_sub,
        s.height AS sub_height, p.role AS placement, q.source, q.measured_at, q.issues, q.height AS q_height, q.person_px, q.night_mode, q.problem_since, q.brightness, q.contrast, q.sharpness, q.frame_share,
        h.uptime, h.checks,
        (SELECT count(*)::int FROM alerts al WHERE al.camera_id = cam.id AND al.status IN ${OPEN}) AS open_alerts
      FROM cameras cam JOIN branches b ON b.id = cam.branch_id
      LEFT JOIN camera_streams s ON s.camera_id = cam.id AND s.kind = 'sub' LEFT JOIN camera_placements p ON p.camera_id = cam.id LEFT JOIN camera_quality q ON q.camera_id = cam.id
      LEFT JOIN LATERAL (SELECT (100.0 * count(*) FILTER (WHERE status = 'online') / nullif(count(*), 0))::float AS uptime, count(*)::int AS checks FROM camera_health WHERE camera_id = cam.id AND checked_at > now() - interval '24 hours') h ON true
      WHERE cam.deleted_at IS NULL AND ($1::uuid IS NULL OR cam.id = $1) ${visible(a, "cam.id")} ORDER BY b.name, cam.name`, [id])).rows;
    const ids = rows.map((r) => r.id as string);
    const rules = (await c.query(`SELECT r.camera_id, r.detection_type, r.params, r.is_enabled, z.updated_at AS zone_at, ref.zone_id IS NOT NULL AS reference
      FROM ai_rules r LEFT JOIN detection_zones z ON z.id = r.zone_id LEFT JOIN zone_references ref ON ref.zone_id = r.zone_id WHERE r.camera_id = ANY($1) AND r.deleted_at IS NULL`, [ids])).rows;
    const taughtRows = (await c.query("SELECT item, passed, caught_pct::float AS caught FROM clothing_models")).rows;
    const marked = (await c.query("SELECT count(*)::int AS n FROM training_samples WHERE labelled_at IS NOT NULL")).rows[0].n as number;
    const tests = (await c.query(`SELECT t.camera_id, t.detection, t.correct, t.note, t.tested_at, u.full_name AS by FROM camera_detection_tests t LEFT JOIN tenant_users u ON u.id = t.tested_by WHERE t.camera_id = ANY($1)`, [ids])).rows;
    const marks = (await c.query(`SELECT al.camera_id, al.detection_type, r.params, count(*) FILTER (WHERE al.verification = 'confirmed')::int AS real, count(*) FILTER (WHERE al.verification = 'false_positive')::int AS wrong
      FROM alerts al JOIN ai_rules r ON r.id = al.rule_id WHERE al.camera_id = ANY($1) AND al.first_seen_at > now() - interval '30 days' AND al.verification <> 'unverified' GROUP BY 1, 2, 3`, [ids])).rows;
    const taught = Object.fromEntries(taughtRows.map((t) => [t.item, { passed: t.passed, caughtPct: t.caught }]));
    const now = Date.now(), recent = (d: Date | null, min: number) => !!d && now - new Date(d).getTime() < min * 60_000;

    return rows.map((r) => {
      const on = rules.filter((x) => x.camera_id === r.id);
      const aiRunning = r.ai_enabled && r.ai_status === "active" && recent(r.ai_last_seen_at, 5);
      // An unstable camera still sends video, and so does a new one whose video AI already reads.
      const online = ["online", "unstable"].includes(r.status) || (r.status === "not_configured" && aiRunning);
      const fresh = recent(r.measured_at, FRESH_MIN);
      // AI reads a copy of at most 1280 wide, so the camera's own size is what counts.
      const height: number | null = r.sub_height && r.has_sub ? r.sub_height : parseResolution(r.resolution)?.height ?? r.q_height ?? null;
      const problems: string[] = fresh ? [...r.issues] : [];
      if (r.status === "unstable" || (r.checks >= 20 && r.uptime < 90)) { if (!problems.includes("unstable")) problems.push("unstable"); }
      if (height !== null && height < LOW_HEIGHT) problems.push("low_resolution");
      const m: CapInput["marks"] = {};
      for (const x of marks.filter((x) => x.camera_id === r.id)) for (const d of detectionsOf(x.detection_type, x.params?.ppeItems)) m[d] = { real: (m[d]?.real ?? 0) + x.real, wrong: (m[d]?.wrong ?? 0) + x.wrong };
      const mine = tests.filter((t) => t.camera_id === r.id);
      const input: CapInput = {
        online, aiOn: r.ai_enabled, aiRunning, placement: r.placement, taught, marked, marks: m,
        quality: fresh ? { issues: problems.filter((p) => p !== "low_resolution"), height: height ?? r.q_height, personPx: r.person_px, night: r.night_mode } : null,
        rules: on.map((x) => ({ type: x.detection_type, items: x.params?.ppeItems ?? [], enabled: x.is_enabled, zoneAt: x.zone_at, reference: x.reference })),
        tests: Object.fromEntries(mine.map((t) => [t.detection, { correct: t.correct, at: t.tested_at }])),
      };
      const capabilities = DETECTIONS.map((d) => capability(d, input));
      const enabled = on.filter((x) => x.is_enabled).length;
      const attention: string[] = [];
      if (["offline", "auth_failed", "error"].includes(r.status)) attention.push("offline");
      else if (r.ai_enabled && enabled && !aiRunning && plan.active) attention.push("ai_stopped");
      if (problems.some((p) => p !== "low_resolution")) attention.push("picture");
      if (capabilities.some((k) => k.running && ["insufficient_visibility", "needs_calibration"].includes(k.status))) attention.push("detection");
      return {
        id: r.id, name: r.name, branch: r.branch, location: r.location, status: r.status, online, connectionMode: r.connection_mode, aiOn: r.ai_enabled, aiRunning, aiMessage: r.ai_enabled ? r.ai_status_message : null,
        rulesOn: enabled, openAlerts: r.open_alerts, attention, capabilities,
        quality: { known: fresh, source: r.source ?? null, measuredAt: r.measured_at, problems, since: fresh ? r.problem_since : null, height, personPx: r.person_px, night: fresh ? r.night_mode : null,
          brightness: r.brightness, contrast: r.contrast, sharpness: r.sharpness, frameShare: r.frame_share },
        tests: mine.map((t) => ({ detection: t.detection, correct: t.correct, note: t.note, at: t.tested_at, by: t.by })),
      };
    });
  }

  const violations = async (c: pg.PoolClient, a: Auth, cameraId: string | null, limit: number) => (!a.permissions.has("alerts.view") ? [] : (await c.query(`
    SELECT al.id, al.title, al.detection_type, al.priority, al.status, al.first_seen_at, al.last_seen_at, al.event_count, al.max_confidence::float AS confidence, al.camera_id, cam.name AS camera, b.name AS branch,
      CASE WHEN mo.key IS NOT NULL THEN '/api/tenant/media/' || mo.key END AS snapshot_url, ${CLIP_SQL} AS clip
    FROM alerts al JOIN cameras cam ON cam.id = al.camera_id LEFT JOIN branches b ON b.id = al.branch_id LEFT JOIN media_objects mo ON mo.key = al.snapshot_object_key AND mo.expires_at > now() ${CLIP_JOIN}
    WHERE ($1::uuid IS NULL OR al.camera_id = $1) AND ($1::uuid IS NOT NULL OR al.status IN ${OPEN}) ${visible(a, "al.camera_id")} ORDER BY al.last_seen_at DESC LIMIT $2`, [cameraId, limit])).rows);

  app.get("/monitoring", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    return db.tx(dbContext(a), async (c) => {
      const cams = await cameras(c, a), n = (f: (x: (typeof cams)[number]) => boolean) => cams.filter(f).length;
      const active = a.permissions.has("alerts.view") ? (await c.query(`SELECT count(*)::int AS n FROM alerts al JOIN cameras cam ON cam.id = al.camera_id AND cam.deleted_at IS NULL WHERE al.status IN ${OPEN} ${visible(a, "al.camera_id")}`)).rows[0].n : null;
      return {
        at: new Date().toISOString(), canManage: a.permissions.has("cameras.manage"), detections: DETECTIONS.map((key) => ({ key, name: DETECTION_NAME[key] })),
        totals: { cameras: cams.length, connected: n((x) => x.online), processing: n((x) => x.aiRunning), detectionOn: n((x) => x.aiOn && x.rulesOn > 0), offline: n((x) => x.attention.includes("offline")),
          poorQuality: n((x) => x.quality.problems.length > 0), attention: n((x) => x.attention.length > 0), violations: active },
        cameras: cams, violations: await violations(c, a, null, 6), clips: await clipSettings(c),
      };
    });
  });

  async function one(c: pg.PoolClient, a: Auth, id: string) {
    const cam = (await cameras(c, a, id))[0];
    if (!cam) throw notFound("Camera not found");
    return cam;
  }

  app.get("/monitoring/cameras/:id", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const camera = await one(c, a, id), canManage = a.permissions.has("cameras.manage");
      const changes = canManage ? (await c.query(`SELECT k.id, k.change, k.before, k.after, k.status, k.message, k.created_at, u.full_name AS by FROM camera_commands k LEFT JOIN tenant_users u ON u.id = k.created_by
        WHERE k.camera_id = $1 AND k.change IS NOT NULL ORDER BY k.created_at DESC LIMIT 5`, [id])).rows : [];
      return { camera, canManage, violations: await violations(c, a, id, 6), changes };
    });
  });

  /** A person looked at this camera's live AI result and says whether it was right. */
  app.post("/monitoring/cameras/:id/tests", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const b = z.object({ detection: z.enum(DETECTIONS), correct: z.boolean(), note: z.string().trim().max(300).optional() }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      const cam = await one(c, a, id), cap = cam.capabilities.find((k) => k.key === b.detection)!;
      if (cap.status === "model_unavailable") throw conflict(`${cap.name}: there is no AI model to test yet.`, "model_unavailable");
      if (b.correct && !cam.aiRunning) throw conflict("AI is not running on this camera now, so there is no result to confirm.", "ai_not_running");
      if (b.correct && !cap.running) throw conflict(`Turn on a rule for "${cap.name}" on this camera first, so AI has something to show.`, "no_rule");
      if (b.correct && cap.status === "insufficient_visibility") throw conflict(`${cap.reason} Fix the picture before confirming this.`, "insufficient_visibility");
      await c.query(`INSERT INTO camera_detection_tests (tenant_id, camera_id, detection, correct, note, tested_by) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (tenant_id, camera_id, detection) DO UPDATE SET correct = $4, note = $5, tested_by = $6, tested_at = now()`, [a.tenantId, id, b.detection, b.correct, b.note || null, a.userId]);
      await audit(c, { ...meta(req, a), action: "camera.detection_tested", targetType: "camera", targetId: id, metadata: { detection: b.detection, correct: b.correct } });
      return { camera: await one(c, a, id) };
    });
  });

  // ------------------------------------------------------------------ evidence clips
  app.get("/evidence-settings", async (req) => {
    const a = requireTenantPermission(req, "alerts.view");
    return db.tx(dbContext(a), async (c) => ({ ...(await clipSettings(c)), choices: CLIP_DAYS, canChange: a.permissions.has("cameras.manage") }));
  });
  app.put("/evidence-settings", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const b = z.object({ on: z.boolean(), days: z.number().refine((d) => (CLIP_DAYS as readonly number[]).includes(d), "Choose 1, 3, 7 or 30 days") }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await c.query(`INSERT INTO evidence_settings (tenant_id, clips_on, clip_days) VALUES ($1, $2, $3) ON CONFLICT (tenant_id) DO UPDATE SET clips_on = $2, clip_days = $3, updated_at = now()`, [a.tenantId, b.on, b.days]);
      // A shorter time applies to clips already kept; a longer one only to those still here.
      await c.query("UPDATE media_objects SET expires_at = created_at + make_interval(days => $1) WHERE kind = 'clip' AND expires_at > now()", [b.days]);
      await audit(c, { ...meta(req, a), action: "evidence.settings_updated", targetType: "tenant", targetId: a.tenantId!, metadata: b });
      return { ok: true };
    });
  });

  app.get("/clips/:id/video", async (req, reply) => {
    const a = requireTenantPermission(req, "alerts.view");
    const { id } = idParam.parse(req.params);
    const { download } = z.object({ download: z.enum(["1"]).optional() }).parse(req.query);
    const first = !req.headers.range || /^bytes=0-/.test(req.headers.range);
    const clip = await db.tx(dbContext(a), async (c) => {
      const r = (await c.query(`SELECT m.data, m.storage, m.object_key, k.alert_id, k.event_at FROM event_clips k JOIN media_objects m ON m.key = k.media_key AND m.expires_at > now() WHERE k.id = $1 AND k.status = 'ready' ${visible(a, "k.camera_id")}`, [id])).rows[0];
      if (r && (download || first)) await audit(c, { ...meta(req, a), action: download ? "evidence.clip_downloaded" : "evidence.clip_viewed", targetType: "alert", targetId: r.alert_id });
      return r;
    });
    if (!clip) throw notFound("Clip not found or deleted after the retention period");
    let body: Buffer | null = clip.data;
    if (clip.storage === "s3") {
      if (!app.deps.objects) throw new HttpError(503, "storage_unavailable", "Evidence storage is not configured on this server");
      body = await app.deps.objects.get(clip.object_key);
    }
    if (!body) throw notFound("Clip not found or deleted after the retention period");
    const range = download ? null : parseRange(req.headers.range, body.length);
    reply.header("content-type", "video/mp4").header("accept-ranges", "bytes").header("cache-control", "private, no-store").header("x-content-type-options", "nosniff")
      .header("content-disposition", download ? `attachment; filename="lensmon-${new Date(clip.event_at).toISOString().slice(0, 19).replace(/[:T]/g, "-")}.mp4"` : "inline");
    if (range === false) return reply.status(416).header("content-range", `bytes */${body.length}`).header("content-type", "application/json").send({ error: { code: "bad_range", message: "This part of the clip does not exist" } });
    if (!range) return reply.send(body);
    return reply.status(206).header("content-range", `bytes ${range.start}-${range.end}/${body.length}`).send(body.subarray(range.start, range.end + 1));
  });

  // ------------------------------------------------------------------ picture settings inside the camera
  const show = (k: Record<string, unknown>) => ({ id: k.id, status: k.status === "sent" ? "pending" : k.status, code: k.code, message: k.message, before: k.before, after: k.after, options: k.options, change: k.change });

  /** Reads (no change) or changes the picture settings. Cameras behind an Edge computer answer a few seconds later. */
  app.post("/cameras/:id/controls", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const { change } = z.object({ change: imagingChange.nullable() }).strict().parse(req.body) as { change: ImagingChange | null };
    const s = await db.tx(dbContext(a), async (c) => {
      const cam = (await c.query("SELECT * FROM cameras WHERE id = $1 AND deleted_at IS NULL", [id])).rows[0] as (CameraRow & { edge_device_id: string | null }) | undefined;
      if (!cam) throw notFound("Camera not found");
      if (!cam.host) throw conflict("This camera has no address yet.", "not_configured");
      // One rejected login pauses every camera at that address, so a recorder never locks the account.
      const locked = (await c.query(`SELECT 1 FROM camera_commands k JOIN cameras x ON x.id = k.camera_id WHERE x.host = $1 AND k.code = 'auth_failed' AND k.created_at > greatest(now() - make_interval(hours => $2), (SELECT max(updated_at) FROM camera_credentials WHERE camera_id = $3))`, [cam.host, LOGIN_PAUSE_HOURS, id])).rowCount;
      if (locked) throw conflict("The camera rejected the ONVIF login a short time ago. Lensmon waits 6 hours before trying again, so the account is not locked. Updating the camera's password also clears this.", "login_paused");
      if (change) {
        const old = (await c.query("SELECT options FROM camera_commands WHERE camera_id = $1 AND status = 'done' AND created_at > now() - interval '1 hour' LIMIT 1", [id])).rowCount;
        if (!old) throw conflict("Read the camera's settings first.", "read_first");
      }
      if (cam.connection_mode === "edge") {
        const d = (await c.query("SELECT id, agent_version, status = 'active' AND last_seen_at > now() - interval '3 minutes' AS up FROM edge_devices WHERE id = $1", [cam.edge_device_id])).rows[0];
        if (!d?.up) throw conflict("The Edge computer at this location is not connected now.", "edge_offline");
        if (!agentCanControl(d.agent_version)) throw conflict("The Lensmon program on the Edge computer is too old for this. Update it first: the commands are on the Edge devices page.", "agent_too_old");
        await c.query("DELETE FROM camera_commands WHERE camera_id = $1 AND status = 'pending'", [id]);
      }
      const k = (await c.query("INSERT INTO camera_commands (tenant_id, camera_id, edge_device_id, change, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *",
        [a.tenantId, id, cam.connection_mode === "edge" ? cam.edge_device_id : null, change ? JSON.stringify(change) : null, a.userId])).rows[0];
      if (change) await audit(c, { ...meta(req, a), action: "camera.picture_changed", targetType: "camera", targetId: id, metadata: change });
      return { cam, k, creds: cam.connection_mode === "edge" ? null : await loadCredentials(c, vault, cam.tenant_id, id) };
    });
    if (s.cam.connection_mode === "edge") return { command: show(s.k) };
    const r = await cameraImaging({ protocol: s.cam.protocol, host: s.cam.host!, onvifPort: s.cam.onvif_port, path: s.cam.rtsp_path, subPath: s.cam.rtsp_sub_path, username: s.creds?.username ?? null, password: s.creds?.password ?? null }, change, { resolve: cameraNet.resolve });
    return { command: show(await db.tx(dbContext(a), (c) => finishCommand(c, s.k.id, r))) };
  });

  app.get("/cameras/:id/controls/:commandId", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const p = z.object({ id: uuid, commandId: uuid }).parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      await c.query(`UPDATE camera_commands SET status = 'failed', code = 'no_answer', message = 'The Edge computer did not answer in time.', done_at = now() WHERE id = $1 AND status IN ('pending', 'sent') AND created_at < now() - make_interval(secs => $2)`, [p.commandId, EDGE_WAIT_SEC]);
      const k = (await c.query("SELECT * FROM camera_commands WHERE id = $1 AND camera_id = $2", [p.commandId, p.id])).rows[0];
      if (!k) throw notFound("Not found");
      return { command: show(k) };
    });
  });
}

export async function finishCommand(c: pg.PoolClient, id: string, r: ImagingResult) {
  return (await c.query(`UPDATE camera_commands SET status = $2, code = $3, message = $4, before = $5, after = $6, options = $7, done_at = now() WHERE id = $1 AND status IN ('pending', 'sent') RETURNING *`,
    r.ok ? [id, "done", null, null, JSON.stringify(r.before), r.after ? JSON.stringify(r.after) : null, JSON.stringify(r.options)] : [id, "failed", r.code, r.message.slice(0, 300), null, null, null])).rows[0];
}
