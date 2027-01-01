/**
 * Client camera API: cameras, connection tests, live playback tokens, favourites, viewer camera
 * access and Edge devices. Tenant comes only from the session; RLS scopes every query.
 *
 * Credentials: accepted on create/update/test, encrypted at rest, NEVER returned. Responses only
 * say whether credentials are set.
 */
import { parsePatch } from "../lib/patch.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { dbContext, requireAuth, requireTenantPermission, type Auth } from "../auth/context.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../lib/errors.js";
import { randomToken, sha256 } from "../security/tokens.js";
import { probeCamera, type ProbeInput, type ProbeReport } from "../cameras/probe.js";
import { applyTemplate, normaliseRtspPath, VENDOR_TEMPLATES } from "../cameras/templates.js";
import { healthFromProbe, loadCredentials, recordHealth, saveCredentials, syncCameraToGateway, type CameraRow, type Creds } from "../cameras/service.js";
import { streamPath } from "../media/gateway.js";
import { signPlayback } from "../media/tokens.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const text = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => v || null);
const port = z.coerce.number().int().min(1).max(65535);

const connectionFields = {
  connectionMode: z.enum(["direct", "edge"]),
  edgeDeviceId: uuid.optional().nullable(),
  protocol: z.enum(["rtsp", "onvif", "nvr_channel"]),
  host: z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9.\-:]+$/, "Enter a host name or IP address only (no rtsp:// or path)"),
  rtspPort: port.default(554),
  rtspPath: text(300),
  rtspSubPath: text(300),
  onvifPort: port.optional().nullable(),
  vendorTemplate: text(40),
  channel: z.coerce.number().int().min(1).max(256).optional().nullable(),
  rtspTransport: z.enum(["tcp", "udp"]).default("tcp"),
  username: z.string().max(128).optional(),
  password: z.string().max(256).optional(),
};
const connectionSchema = z.object(connectionFields);
const cameraSchema = z.object({
  name: z.string().trim().min(1).max(120),
  branchId: uuid,
  location: text(160),
  manufacturer: text(80),
  model: text(80),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  notes: text(1000),
  aiEnabled: z.boolean().default(false),
  skipTest: z.boolean().default(false),
  ...connectionFields,
});
const cameraPatch = cameraSchema.extend({ clearCredentials: z.boolean().optional() });

type ConnectionInput = z.infer<typeof connectionSchema>;

/** Turns wizard input into stored paths. Templates fill in paths only where none was typed. */
function resolvePaths(i: Partial<ConnectionInput>) {
  let main = i.rtspPath ?? null, sub = i.rtspSubPath ?? null, rtspPort = i.rtspPort ?? 554;
  if (i.vendorTemplate && i.vendorTemplate !== "custom") {
    const t = applyTemplate(i.vendorTemplate, i.channel ?? 1);
    if (!t) throw badRequest("Unknown camera brand template.", "invalid_template");
    main ??= t.main; sub ??= t.sub;
  }
  const mainN = main ? normaliseRtspPath(main) : null;
  const subN = sub ? normaliseRtspPath(sub) : null;
  if (main && !mainN) throw badRequest("The stream path is not valid. Enter only the part after the port, for example /Streaming/Channels/101.", "invalid_path");
  if (sub && !subN) throw badRequest("The sub-stream path is not valid.", "invalid_path");
  if (!mainN && i.protocol !== "onvif") throw badRequest("Enter a stream path or choose the camera brand.", "path_required");
  return { main: mainN, sub: subN, rtspPort };
}

const PUBLIC_CAMERA_COLUMNS = `c.id, c.name, c.branch_id, b.name AS branch_name, c.location, c.status, c.stream_status,
  c.resolution, c.fps, c.video_codec, c.last_connected_at, c.last_health_check_at, c.last_error_code, c.last_error_message,
  c.ai_enabled, c.ai_status, c.tags, c.created_at, c.connection_mode,
  (c.rtsp_sub_path IS NOT NULL) AS has_sub_stream`;
const ADMIN_CAMERA_COLUMNS = `${PUBLIC_CAMERA_COLUMNS}, c.manufacturer, c.model, c.protocol, c.host, c.port AS rtsp_port,
  c.rtsp_path, c.rtsp_sub_path, c.onvif_port, c.rtsp_transport, c.vendor_template, c.edge_device_id, e.name AS edge_device_name,
  c.notes, (cc.camera_id IS NOT NULL) AS has_credentials`;

export default async function cameraRoutes(app: FastifyInstance) {
  const { db, vault, config, gateway, cameraNet } = app.deps;

  app.addHook("preHandler", async (req) => {
    const a = requireAuth(req);
    if (!a.tenantId || a.role === "super_admin") throw forbidden("This area is only available inside a client account");
  });

  const meta = (req: FastifyRequest, a: Auth) => ({
    tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null,
  });
  // Users who can manage cameras see them all; everyone else sees only cameras granted to them.
  const viewerScope = (a: Auth, alias = "c") =>
    !a.permissions.has("cameras.manage")
      ? `AND ${alias}.id IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = '${a.userId}'::uuid)` : "";
  // a.userId comes from the server-side session, never from input.

  const runProbe = (input: ProbeInput) => cameraNet.probe(input, { resolve: cameraNet.resolve });

  async function getCamera(c: pg.PoolClient, id: string): Promise<CameraRow> {
    const cam = (await c.query("SELECT * FROM cameras WHERE id = $1 AND deleted_at IS NULL", [id])).rows[0];
    if (!cam) throw notFound("Camera not found");
    return cam;
  }

  /** Pushes one camera's config to the media gateway after its transaction has committed. */
  async function syncAfterCommit(a: Auth, id: string, req: FastifyRequest) {
    if (!gateway.enabled) return;
    try {
      await db.tx(dbContext(a), async (c) => {
        const cam = (await c.query("SELECT * FROM cameras WHERE id = $1", [id])).rows[0] as CameraRow | undefined;
        if (!cam) return;
        const creds = cam.connection_mode === "direct" ? await loadCredentials(c, vault, cam.tenant_id, cam.id) : null;
        const r = await syncCameraToGateway(gateway, cam, creds, cameraNet.resolve);
        if (!r.ok) await c.query("UPDATE cameras SET status = 'error', last_error_code = $2, last_error_message = $3 WHERE id = $1", [id, r.code, r.message]);
      });
    } catch (err) {
      // The health worker reconciles the gateway every sweep, so a failure here self-heals.
      req.log.warn({ err, cameraId: id }, "gateway sync failed");
    }
  }

  async function assertCanAddCamera(c: pg.PoolClient, tenantId: string) {
    // Serialise camera creation per tenant so two parallel requests cannot both take the last slot.
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('camera-limit:' || $1, 0))", [tenantId]);
    const sub = (await c.query("SELECT effective_status, total_camera_limit FROM current_subscriptions")).rows[0];
    if (!sub) throw forbidden("Your company does not have a subscription yet. Contact Lensmon AI to activate one.", "no_subscription");
    if (!["active", "trialing"].includes(sub.effective_status)) {
      throw forbidden(`Your subscription is ${sub.effective_status.replace("_", " ")}. Renew it to add cameras.`, "subscription_inactive");
    }
    const used = (await c.query("SELECT count(*)::int AS n FROM cameras WHERE deleted_at IS NULL")).rows[0].n as number;
    if (used >= sub.total_camera_limit) {
      throw new HttpError(409, "camera_limit_reached",
        `Your plan allows ${sub.total_camera_limit} camera${sub.total_camera_limit === 1 ? "" : "s"} and all are in use. Upgrade your plan or remove a camera first.`,
        { used, limit: sub.total_camera_limit });
    }
  }

  async function assertEdgeDevice(c: pg.PoolClient, mode: string, edgeDeviceId: string | null | undefined, branchId: string) {
    if (mode !== "edge") return null;
    if (!edgeDeviceId) throw badRequest("Choose the Edge device that can reach this camera.", "edge_device_required");
    const d = (await c.query("SELECT id, branch_id, status FROM edge_devices WHERE id = $1", [edgeDeviceId])).rows[0];
    if (!d) throw badRequest("Edge device not found.", "edge_device_required");
    if (d.status === "revoked") throw badRequest("That Edge device has been revoked.", "edge_device_revoked");
    if (d.branch_id !== branchId) throw badRequest("The Edge device must be at the same branch as the camera.", "edge_branch_mismatch");
    return d.id as string;
  }

  // ---------------------------------------------------------------- reference data for the wizard
  app.get("/cameras/meta", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    return db.tx(dbContext(a), async (c) => {
      const sub = (await c.query("SELECT effective_status, total_camera_limit FROM current_subscriptions")).rows[0] ?? null;
      const used = (await c.query("SELECT count(*)::int AS n FROM cameras WHERE deleted_at IS NULL")).rows[0].n;
      const branches = (await c.query("SELECT id, name FROM branches ORDER BY name")).rows;
      const edgeDevices = a.permissions.has("cameras.manage")
        ? (await c.query("SELECT id, name, branch_id, status, last_seen_at FROM edge_devices WHERE status <> 'revoked' ORDER BY name")).rows : [];
      return {
        templates: VENDOR_TEMPLATES,
        branches, edgeDevices,
        usage: { used, limit: sub?.total_camera_limit ?? 0, subscriptionStatus: sub?.effective_status ?? null },
        liveVideoAvailable: gateway.enabled,
      };
    });
  });

  // ---------------------------------------------------------------- list / detail
  const listQuery = z.object({
    branchId: uuid.optional(),
    status: z.enum(["all", "online", "offline", "unstable", "auth_failed", "error", "not_configured", "problem"]).default("all"),
    search: z.string().trim().max(100).optional(),
    favourites: z.enum(["1", "0"]).optional(),
  });

  app.get("/cameras", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    const q = listQuery.parse(req.query);
    const manage = a.permissions.has("cameras.manage");
    return db.tx(dbContext(a), async (c) => {
      const where = ["c.deleted_at IS NULL"];
      const params: unknown[] = [a.userId];
      if (q.branchId) { params.push(q.branchId); where.push(`c.branch_id = $${params.length}`); }
      if (q.status === "problem") where.push("c.status IN ('offline','auth_failed','error','unstable')");
      else if (q.status !== "all") { params.push(q.status); where.push(`c.status = $${params.length}`); }
      if (q.search) { params.push(`%${q.search.replace(/[%_\\]/g, "\\$&")}%`); where.push(`(c.name ILIKE $${params.length} OR c.location ILIKE $${params.length})`); }
      if (q.favourites === "1") where.push("f.camera_id IS NOT NULL");
      const rows = (await c.query(`
        SELECT ${manage ? ADMIN_CAMERA_COLUMNS : PUBLIC_CAMERA_COLUMNS}, (f.camera_id IS NOT NULL) AS is_favourite
        FROM cameras c
        JOIN branches b ON b.id = c.branch_id
        LEFT JOIN user_camera_favourites f ON f.camera_id = c.id AND f.user_id = $1
        ${manage ? "LEFT JOIN camera_credentials cc ON cc.camera_id = c.id LEFT JOIN edge_devices e ON e.id = c.edge_device_id" : ""}
        WHERE ${where.join(" AND ")} ${viewerScope(a)}
        ORDER BY (f.camera_id IS NULL), b.name, c.name`, params)).rows;
      return { cameras: rows };
    });
  });

  app.get("/cameras/:id", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    const { id } = idParam.parse(req.params);
    const manage = a.permissions.has("cameras.manage");
    return db.tx(dbContext(a), async (c) => {
      const cam = (await c.query(`
        SELECT ${manage ? ADMIN_CAMERA_COLUMNS : PUBLIC_CAMERA_COLUMNS},
               EXISTS (SELECT 1 FROM user_camera_favourites f WHERE f.camera_id = c.id AND f.user_id = $2) AS is_favourite
        FROM cameras c JOIN branches b ON b.id = c.branch_id
        ${manage ? "LEFT JOIN camera_credentials cc ON cc.camera_id = c.id LEFT JOIN edge_devices e ON e.id = c.edge_device_id" : ""}
        WHERE c.id = $1 AND c.deleted_at IS NULL ${viewerScope(a)}`, [id, a.userId])).rows[0];
      if (!cam) throw notFound("Camera not found");
      const health = (await c.query(`
        SELECT round(100.0 * count(*) FILTER (WHERE status = 'online') / nullif(count(*), 0), 1)::float AS uptime_24h,
               count(*)::int AS checks_24h, round(avg(latency_ms))::int AS avg_latency_ms
        FROM camera_health WHERE camera_id = $1 AND checked_at > now() - interval '24 hours'`, [id])).rows[0];
      return { camera: cam, health };
    });
  });

  // ---------------------------------------------------------------- connection test (no save)
  app.post("/cameras/test", { config: { rateLimit: { max: 20, timeWindow: "1 minute", keyGenerator: (r: FastifyRequest) => `cam-test:${r.auth?.userId ?? r.ip}` } } }, async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const body = connectionSchema.extend({ cameraId: uuid.optional(), rtspUrl: z.string().max(600).optional() }).parse(req.body);
    if (body.connectionMode === "edge") {
      throw badRequest("Cameras behind an Edge device are tested by the device itself. Save the camera and its status appears within a minute.", "edge_tests_on_device");
    }
    const paths = resolvePaths(body);
    let creds: Creds | null = body.username || body.password ? { username: body.username ?? "", password: body.password ?? "" } : null;
    if (!creds && body.cameraId) {
      creds = await db.tx(dbContext(a), async (c) => { await getCamera(c, body.cameraId!); return loadCredentials(c, vault, a.tenantId!, body.cameraId!); });
    }
    const report = await runProbe({
      protocol: body.protocol, host: body.host, rtspPort: paths.rtspPort, path: paths.main, subPath: paths.sub,
      onvifPort: body.onvifPort ?? null, username: creds?.username, password: creds?.password,
    });
    await db.tx(dbContext(a), (c) => audit(c, { ...meta(req, a), action: "camera.connection_tested", targetType: "camera", targetId: body.cameraId,
      metadata: { host: body.host, ok: report.ok, code: report.code } }));
    return { report: publicReport(report) };
  });

  // ---------------------------------------------------------------- create
  app.post("/cameras", async (req, reply) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const body = cameraSchema.parse(req.body);
    const paths = resolvePaths(body);
    const creds = body.username || body.password ? { username: body.username ?? "", password: body.password ?? "" } : null;

    // Direct cameras are tested before saving (outside the transaction: probes can take seconds).
    let report: ProbeReport | null = null;
    if (body.connectionMode === "direct" && !body.skipTest) {
      report = await runProbe({
        protocol: body.protocol, host: body.host, rtspPort: paths.rtspPort, path: paths.main, subPath: paths.sub,
        onvifPort: body.onvifPort ?? null, username: creds?.username, password: creds?.password,
      });
      if (["private_address", "port_not_allowed", "invalid_host"].includes(report.code ?? "")) {
        throw badRequest(report.message ?? "This address cannot be used.", report.code!);
      }
    } else if (body.connectionMode === "direct") {
      // Even untested, a direct camera must pass the SSRF rules.
      const r = await cameraNet.checkEndpoint(body.host, paths.rtspPort);
      if (!r.ok) throw badRequest(r.message, r.code);
    }
    const main = report?.main?.path ?? paths.main;
    // Keep the typed sub-stream unless the test actually tried it and it failed.
    const subFailed = report?.steps.some((st) => st.step === "sub_stream" && !st.ok) ?? false;
    const sub = report?.sub?.path ?? (subFailed ? null : paths.sub);
    const rtspPort = report?.rtspPort ?? paths.rtspPort;

    const cam = await db.tx(dbContext(a), async (c) => {
      await assertCanAddCamera(c, a.tenantId!);
      const edgeId = await assertEdgeDevice(c, body.connectionMode, body.edgeDeviceId, body.branchId);
      const row = (await c.query(`
        INSERT INTO cameras (tenant_id, branch_id, name, location, manufacturer, model, connection_mode, protocol, host, port,
          rtsp_path, rtsp_sub_path, onvif_port, rtsp_transport, vendor_template, nvr_channel, edge_device_id, tags, notes, ai_enabled, status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'not_configured')
        RETURNING *`,
        [a.tenantId, body.branchId, body.name, body.location, body.manufacturer ?? report?.device?.manufacturer ?? null,
         body.model ?? report?.device?.model ?? null, body.connectionMode, body.protocol, body.host, rtspPort,
         main, sub, body.onvifPort ?? null, body.rtspTransport, body.vendorTemplate, body.channel ?? null, edgeId,
         body.tags, body.notes, body.aiEnabled])).rows[0] as CameraRow;
      await saveCredentials(c, vault, a.tenantId!, row.id, creds);
      for (const kind of ["main", "sub"] as const) {
        if (kind === "sub" && !sub && body.protocol !== "onvif") continue;
        await c.query("INSERT INTO camera_streams (tenant_id, camera_id, kind, gateway_path) VALUES ($1, $2, $3, $4)",
          [a.tenantId, row.id, kind, streamPath(row.id, kind)]);
      }
      if (report) await recordHealth(c, row, healthFromProbe(report));
      await audit(c, { ...meta(req, a), action: "camera.created", targetType: "camera", targetId: row.id,
        metadata: { name: body.name, mode: body.connectionMode, protocol: body.protocol, tested: !!report, testOk: report?.ok ?? null } });
      return row;
    });
    await syncAfterCommit(a, cam.id, req);
    reply.status(201);
    return { camera: { id: cam.id, name: cam.name }, report: report ? publicReport(report) : null };
  });

  // ---------------------------------------------------------------- NVR / DVR: import many channels at once
  // One recorder (Dahua, Hikvision, Uniview…) carries many cameras as channels on the same address and
  // login. This adds the chosen channels in one step instead of one wizard run per channel.
  // Direct mode: every channel is tested first and only working channels are added.
  // Edge mode: the recorder is on the site's LAN, so the Edge device tests each channel after saving.
  // Plan limits are checked for the whole batch: either every channel fits, or nothing is added.
  const nvrImportSchema = z.object({
    branchId: uuid,
    connectionMode: z.enum(["direct", "edge"]),
    edgeDeviceId: uuid.optional().nullable(),
    host: connectionFields.host,
    rtspPort: port.default(554),
    vendorTemplate: z.enum(["dahua", "hikvision", "uniview"]),
    rtspTransport: z.enum(["tcp", "udp"]).default("tcp"),
    username: z.string().max(128).optional(),
    password: z.string().max(256).optional(),
    aiEnabled: z.boolean().default(false),
    manufacturer: text(80),
    channels: z.array(z.object({
      channel: z.coerce.number().int().min(1).max(256),
      name: z.string().trim().max(120).optional(),
    })).min(1).max(64),
  }).superRefine((v, ctx) => {
    const seen = new Set<number>();
    v.channels.forEach((ch, i) => {
      if (seen.has(ch.channel)) ctx.addIssue({ code: "custom", path: ["channels", i, "channel"], message: `Channel ${ch.channel} is listed twice.` });
      seen.add(ch.channel);
    });
  });

  app.post("/cameras/nvr-import", { config: { rateLimit: { max: 10, timeWindow: "1 minute", keyGenerator: (r: FastifyRequest) => `nvr-import:${r.auth?.userId ?? r.ip}` } } }, async (req, reply) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const body = nvrImportSchema.parse(req.body);
    const creds = body.username || body.password ? { username: body.username ?? "", password: body.password ?? "" } : null;
    const wanted = body.channels.map((ch) => {
      const t = applyTemplate(body.vendorTemplate, ch.channel)!;
      return { channel: ch.channel, name: ch.name || `Channel ${ch.channel}`, main: t.main, sub: t.sub };
    });

    // Skip channels of this recorder that are already cameras, so a second import adds only new ones.
    const existing = await db.tx(dbContext(a), async (c) => new Set<number>((await c.query(
      `SELECT nvr_channel FROM cameras WHERE deleted_at IS NULL AND host = $1 AND port = $2 AND vendor_template = $3 AND nvr_channel IS NOT NULL`,
      [body.host, body.rtspPort, body.vendorTemplate])).rows.map((r) => r.nvr_channel as number)));
    const fresh = wanted.filter((w) => !existing.has(w.channel));
    const skipped = wanted.filter((w) => existing.has(w.channel)).map((w) => ({ channel: w.channel, name: w.name, reason: "already_added" as const }));

    // Direct mode: SSRF rules first (one check for the shared address), then test each channel, 4 at a time.
    const reports = new Map<number, ProbeReport>();
    if (body.connectionMode === "direct" && fresh.length) {
      const r = await cameraNet.checkEndpoint(body.host, body.rtspPort);
      if (!r.ok) throw badRequest(r.message, r.code);
      const queue = [...fresh];
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let w = queue.shift(); w; w = queue.shift()) {
          reports.set(w.channel, await runProbe({ protocol: "nvr_channel", host: body.host, rtspPort: body.rtspPort, path: w.main, subPath: w.sub,
            onvifPort: null, username: creds?.username, password: creds?.password }));
        }
      }));
      const fatal = [...reports.values()].find((rep) => ["private_address", "port_not_allowed", "invalid_host"].includes(rep.code ?? ""));
      if (fatal) throw badRequest(fatal.message ?? "This address cannot be used.", fatal.code!);
    }
    const failed = fresh.filter((w) => reports.get(w.channel) && !reports.get(w.channel)!.ok)
      .map((w) => ({ channel: w.channel, name: w.name, code: reports.get(w.channel)!.code, message: reports.get(w.channel)!.message }));
    const toAdd = fresh.filter((w) => !reports.get(w.channel) || reports.get(w.channel)!.ok);

    const added = await db.tx(dbContext(a), async (c) => {
      if (!toAdd.length) return [] as { id: string; name: string; channel: number }[];
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('camera-limit:' || $1, 0))", [a.tenantId]);
      const sub = (await c.query("SELECT effective_status, total_camera_limit FROM current_subscriptions")).rows[0];
      if (!sub) throw forbidden("Your company does not have a subscription yet. Contact Lensmon AI to activate one.", "no_subscription");
      if (!["active", "trialing"].includes(sub.effective_status)) {
        throw forbidden(`Your subscription is ${sub.effective_status.replace("_", " ")}. Renew it to add cameras.`, "subscription_inactive");
      }
      const used = (await c.query("SELECT count(*)::int AS n FROM cameras WHERE deleted_at IS NULL")).rows[0].n as number;
      const free = Math.max(0, sub.total_camera_limit - used);
      if (toAdd.length > free) {
        throw new HttpError(409, "camera_limit_reached",
          `This would add ${toAdd.length} cameras, but your plan has ${free} free of ${sub.total_camera_limit}. Choose fewer channels or upgrade your plan.`,
          { used, limit: sub.total_camera_limit, requested: toAdd.length, free });
      }
      const edgeId = await assertEdgeDevice(c, body.connectionMode, body.edgeDeviceId, body.branchId);
      const out: { id: string; name: string; channel: number }[] = [];
      for (const w of toAdd) {
        const rep = reports.get(w.channel) ?? null;
        const subFailed = rep?.steps.some((st) => st.step === "sub_stream" && !st.ok) ?? false;
        const subPath = rep?.sub?.path ?? (subFailed ? null : w.sub);
        const row = (await c.query(`
          INSERT INTO cameras (tenant_id, branch_id, name, manufacturer, connection_mode, protocol, host, port,
            rtsp_path, rtsp_sub_path, rtsp_transport, vendor_template, nvr_channel, edge_device_id, tags, ai_enabled, status)
          VALUES ($1,$2,$3,$4,$5,'nvr_channel',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'not_configured')
          RETURNING *`,
          [a.tenantId, body.branchId, w.name, body.manufacturer, body.connectionMode, body.host, body.rtspPort,
           rep?.main?.path ?? w.main, subPath, body.rtspTransport, body.vendorTemplate, w.channel, edgeId, ["nvr"], body.aiEnabled])).rows[0] as CameraRow;
        await saveCredentials(c, vault, a.tenantId!, row.id, creds);
        for (const kind of ["main", "sub"] as const) {
          if (kind === "sub" && !subPath) continue;
          await c.query("INSERT INTO camera_streams (tenant_id, camera_id, kind, gateway_path) VALUES ($1, $2, $3, $4)",
            [a.tenantId, row.id, kind, streamPath(row.id, kind)]);
        }
        if (rep) await recordHealth(c, row, healthFromProbe(rep));
        out.push({ id: row.id, name: row.name, channel: w.channel });
      }
      await audit(c, { ...meta(req, a), action: "camera.nvr_imported", targetType: "branch", targetId: body.branchId,
        metadata: { host: body.host, mode: body.connectionMode, brand: body.vendorTemplate, added: out.map((x) => x.channel),
          failed: failed.map((f) => f.channel), skipped: skipped.map((s) => s.channel) } });
      return out;
    });
    for (const cam of added) await syncAfterCommit(a, cam.id, req);
    reply.status(added.length ? 201 : 200);
    return { added, failed, skipped, testedOnDevice: body.connectionMode === "edge" };
  });

  // ---------------------------------------------------------------- update
  app.patch("/cameras/:id", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const body = parsePatch(cameraPatch, req.body);
    const result = await db.tx(dbContext(a), async (c) => {
      const cur = await getCamera(c, id);
      const merged = {
        connectionMode: body.connectionMode ?? cur.connection_mode,
        protocol: (body.protocol ?? cur.protocol) as ConnectionInput["protocol"],
        host: body.host ?? cur.host!,
        rtspPort: body.rtspPort ?? cur.port ?? 554,
        rtspPath: body.rtspPath !== undefined ? body.rtspPath : cur.rtsp_path,
        rtspSubPath: body.rtspSubPath !== undefined ? body.rtspSubPath : cur.rtsp_sub_path,
        vendorTemplate: body.vendorTemplate !== undefined ? body.vendorTemplate : null,
        channel: body.channel ?? null,
      };
      const connectionChanged = ["connectionMode", "protocol", "host", "rtspPort", "rtspPath", "rtspSubPath", "vendorTemplate", "channel", "edgeDeviceId", "username", "password", "clearCredentials", "rtspTransport", "onvifPort"]
        .some((k) => (body as Record<string, unknown>)[k] !== undefined);
      const paths = connectionChanged ? resolvePaths(merged) : { main: cur.rtsp_path, sub: cur.rtsp_sub_path, rtspPort: cur.port ?? 554 };
      const branchId = body.branchId ?? cur.branch_id;
      const edgeId = merged.connectionMode === "edge"
        ? await assertEdgeDevice(c, "edge", body.edgeDeviceId !== undefined ? body.edgeDeviceId : cur.edge_device_id, branchId) : null;
      if (merged.connectionMode === "direct" && connectionChanged) {
        const r = await cameraNet.checkEndpoint(merged.host, paths.rtspPort);
        if (!r.ok) throw badRequest(r.message, r.code);
      }
      await c.query(`
        UPDATE cameras SET name = coalesce($2, name), branch_id = $3, location = CASE WHEN $4::boolean THEN $5 ELSE location END,
          manufacturer = CASE WHEN $6::boolean THEN $7 ELSE manufacturer END, model = CASE WHEN $8::boolean THEN $9 ELSE model END,
          connection_mode = $10, protocol = $11, host = $12, port = $13, rtsp_path = $14, rtsp_sub_path = $15,
          onvif_port = coalesce($16, onvif_port), rtsp_transport = coalesce($17, rtsp_transport), edge_device_id = $18,
          tags = coalesce($19, tags), notes = CASE WHEN $20::boolean THEN $21 ELSE notes END, ai_enabled = coalesce($22, ai_enabled),
          vendor_template = CASE WHEN $23::boolean THEN $24 ELSE vendor_template END,
          status = CASE WHEN $25::boolean THEN 'not_configured' ELSE status END,
          health_fail_streak = CASE WHEN $25::boolean THEN 0 ELSE health_fail_streak END
        WHERE id = $1`,
        [id, body.name ?? null, branchId, body.location !== undefined, body.location ?? null,
         body.manufacturer !== undefined, body.manufacturer ?? null, body.model !== undefined, body.model ?? null,
         merged.connectionMode, merged.protocol, merged.host, paths.rtspPort, paths.main, paths.sub,
         body.onvifPort ?? null, body.rtspTransport ?? null, edgeId, body.tags ?? null, body.notes !== undefined, body.notes ?? null,
         body.aiEnabled ?? null, body.vendorTemplate !== undefined, body.vendorTemplate ?? null, connectionChanged]);
      if (body.clearCredentials) await saveCredentials(c, vault, a.tenantId!, id, null);
      else if (body.username !== undefined || body.password !== undefined) {
        const old = await loadCredentials(c, vault, a.tenantId!, id);
        await saveCredentials(c, vault, a.tenantId!, id, {
          username: body.username ?? old?.username ?? "",
          // An empty password field in the edit form means "keep the current password".
          password: body.password ? body.password : old?.password ?? "",
        });
      }
      await c.query("DELETE FROM camera_streams WHERE camera_id = $1 AND kind = 'sub'", [id]);
      if (paths.sub || merged.protocol === "onvif") {
        await c.query("INSERT INTO camera_streams (tenant_id, camera_id, kind, gateway_path) VALUES ($1, $2, 'sub', $3)", [a.tenantId, id, streamPath(id, "sub")]);
      }
      const changed = Object.keys(body).filter((k) => k !== "password" && k !== "username");
      if (body.username !== undefined || body.password !== undefined || body.clearCredentials) changed.push("credentials");
      await audit(c, { ...meta(req, a), action: "camera.updated", targetType: "camera", targetId: id, metadata: { fields: changed } });
      return { connectionChanged, mode: merged.connectionMode };
    });
    let report: ProbeReport | null = null;
    if (result.connectionChanged && result.mode === "direct") {
      // Re-test straight away so the status (and ONVIF-discovered paths) reflect the new details.
      const { cam, creds } = await db.tx(dbContext(a), async (c) => ({ cam: await getCamera(c, id), creds: await loadCredentials(c, vault, a.tenantId!, id) }));
      report = await runProbe({
        protocol: cam.protocol as ProbeInput["protocol"], host: cam.host!, rtspPort: cam.port ?? 554, path: cam.rtsp_path, subPath: cam.rtsp_sub_path,
        onvifPort: cam.onvif_port, username: creds?.username, password: creds?.password,
      });
      await db.tx(dbContext(a), async (c) => {
        if (report!.ok && cam.protocol === "onvif" && report!.main) {
          await c.query("UPDATE cameras SET rtsp_path = $2, rtsp_sub_path = $3, port = $4 WHERE id = $1", [id, report!.main.path, report!.sub?.path ?? null, report!.rtspPort]);
        }
        await recordHealth(c, cam, healthFromProbe(report!));
      });
    }
    if (result.connectionChanged) await syncAfterCommit(a, id, req);
    return { ok: true, report: report ? publicReport(report) : null };
  });

  // ---------------------------------------------------------------- re-test a saved camera
  app.post("/cameras/:id/check", { config: { rateLimit: { max: 20, timeWindow: "1 minute", keyGenerator: (r: FastifyRequest) => `cam-test:${r.auth?.userId ?? r.ip}` } } }, async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const { cam, creds } = await db.tx(dbContext(a), async (c) => {
      const cam = await getCamera(c, id);
      return { cam, creds: await loadCredentials(c, vault, a.tenantId!, id) };
    });
    if (cam.connection_mode === "edge") {
      throw badRequest("This camera is checked by its Edge device about once a minute. See its latest status below.", "edge_tests_on_device");
    }
    const report = await runProbe({
      protocol: cam.protocol as ProbeInput["protocol"], host: cam.host!, rtspPort: cam.port ?? 554, path: cam.rtsp_path, subPath: cam.rtsp_sub_path,
      onvifPort: cam.onvif_port, username: creds?.username, password: creds?.password,
    });
    await db.tx(dbContext(a), async (c) => {
      await recordHealth(c, cam, healthFromProbe(report));
      await audit(c, { ...meta(req, a), action: "camera.connection_tested", targetType: "camera", targetId: id, metadata: { ok: report.ok, code: report.code } });
    });
    return { report: publicReport(report) };
  });

  // ---------------------------------------------------------------- delete (soft; frees a plan slot)
  app.delete("/cameras/:id", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    await db.tx(dbContext(a), async (c) => {
      const cam = await getCamera(c, id);
      await c.query("UPDATE cameras SET deleted_at = now(), status = 'not_configured' WHERE id = $1", [id]);
      await c.query("DELETE FROM camera_credentials WHERE camera_id = $1", [id]);
      await c.query("DELETE FROM user_camera_grants WHERE camera_id = $1", [id]);
      await c.query("DELETE FROM user_camera_favourites WHERE camera_id = $1", [id]);
      await audit(c, { ...meta(req, a), action: "camera.deleted", targetType: "camera", targetId: id, metadata: { name: cam.name } });
    });
    await syncAfterCommit(a, id, req);
    return { ok: true };
  });

  // ---------------------------------------------------------------- live playback
  app.post("/cameras/:id/playback", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    const { id } = idParam.parse(req.params);
    const { stream } = z.object({ stream: z.enum(["main", "sub"]).default("sub") }).parse(req.body ?? {});
    if (!gateway.enabled || !config.MEDIA_TOKEN_SECRET) {
      throw new HttpError(503, "live_video_unavailable", "Live video is not enabled on this Lensmon AI installation yet.");
    }
    return db.tx(dbContext(a), async (c) => {
      const cam = (await c.query(`SELECT c.id, c.name, c.rtsp_sub_path, c.protocol, c.host, c.connection_mode FROM cameras c
        WHERE c.id = $1 AND c.deleted_at IS NULL ${viewerScope(a)}`, [id])).rows[0];
      if (!cam) throw notFound("Camera not found");
      if (!cam.host) throw conflict("This camera is not configured yet.", "camera_not_configured");
      const sub = (await c.query("SELECT effective_status FROM current_subscriptions")).rows[0];
      if (!sub || !["active", "trialing", "past_due"].includes(sub.effective_status)) {
        throw forbidden("Live view is paused because the subscription is not active. Please renew to continue.", "subscription_inactive");
      }
      const hasSub = !!cam.rtsp_sub_path || (await c.query("SELECT 1 FROM camera_streams WHERE camera_id = $1 AND kind = 'sub'", [id])).rowCount! > 0;
      const kind = stream === "sub" && hasSub ? "sub" : "main";
      const path = streamPath(id, kind);
      // Edge devices relay the full-quality stream only on demand; tell the device it is wanted.
      if (kind === "main" && cam.connection_mode === "edge") {
        await c.query("UPDATE cameras SET main_wanted_until = now() + interval '3 minutes' WHERE id = $1", [id]);
      }
      const t = signPlayback(config.MEDIA_TOKEN_SECRET!, { path, userId: a.userId, tenantId: a.tenantId! });
      await audit(c, { ...meta(req, a), action: "camera.live_view", targetType: "camera", targetId: id, metadata: { stream: kind } });
      return {
        stream: kind, whepUrl: `${config.MEDIA_PUBLIC_WEBRTC_URL.replace(/\/$/, "")}/${path}/whep`,
        token: t.token, expiresAt: t.expiresAt, sessionEndsAt: t.sessionEndsAt, fallbackStream: kind === "sub" ? "main" : null,
      };
    });
  });

  // ---------------------------------------------------------------- favourites
  app.put("/cameras/:id/favourite", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    const { id } = idParam.parse(req.params);
    await db.tx(dbContext(a), async (c) => {
      const ok = (await c.query(`SELECT 1 FROM cameras c WHERE c.id = $1 AND c.deleted_at IS NULL ${viewerScope(a)}`, [id])).rowCount;
      if (!ok) throw notFound("Camera not found");
      await c.query("INSERT INTO user_camera_favourites (tenant_id, user_id, camera_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [a.tenantId, a.userId, id]);
    });
    return { ok: true };
  });
  app.delete("/cameras/:id/favourite", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    const { id } = idParam.parse(req.params);
    await db.tx(dbContext(a), async (c) => {
      // Removing your own favourite always works (even after losing access); otherwise the camera must be one you can see.
      const removed = (await c.query("DELETE FROM user_camera_favourites WHERE user_id = $1 AND camera_id = $2", [a.userId, id])).rowCount;
      if (!removed && !(await c.query(`SELECT 1 FROM cameras c WHERE c.id = $1 AND c.deleted_at IS NULL ${viewerScope(a)}`, [id])).rowCount) {
        throw notFound("Camera not found");
      }
    });
    return { ok: true };
  });

  // ---------------------------------------------------------------- health
  app.get("/cameras/:id/health", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    const { id } = idParam.parse(req.params);
    const { hours } = z.object({ hours: z.coerce.number().int().min(1).max(24 * 30).default(24) }).parse(req.query);
    return db.tx(dbContext(a), async (c) => {
      const ok = (await c.query(`SELECT 1 FROM cameras c WHERE c.id = $1 AND c.deleted_at IS NULL ${viewerScope(a)}`, [id])).rowCount;
      if (!ok) throw notFound("Camera not found");
      const checks = (await c.query(`SELECT checked_at, status, latency_ms, frame_rate, error_code, error_message
        FROM camera_health WHERE camera_id = $1 AND checked_at > now() - make_interval(hours => $2) ORDER BY checked_at DESC LIMIT 500`, [id, hours])).rows;
      return { checks };
    });
  });

  app.get("/camera-health", async (req) => {
    const a = requireTenantPermission(req, "cameras.view");
    return db.tx(dbContext(a), async (c) => {
      const cameras = (await c.query(`
        SELECT c.id, c.name, b.name AS branch_name, c.status, c.connection_mode, c.last_health_check_at, c.last_connected_at,
               c.last_error_code, c.last_error_message, c.resolution, c.fps, c.health_fail_streak,
               h.uptime_24h, h.checks_24h, h.avg_latency_ms, w.uptime_7d,
               (SELECT array_agg(s.status ORDER BY s.checked_at) FROM (
                  SELECT status, checked_at FROM camera_health WHERE camera_id = c.id ORDER BY checked_at DESC LIMIT 30) s) AS recent
        FROM cameras c JOIN branches b ON b.id = c.branch_id
        LEFT JOIN LATERAL (SELECT round(100.0 * count(*) FILTER (WHERE status = 'online') / nullif(count(*), 0), 1)::float AS uptime_24h,
                                  count(*)::int AS checks_24h, round(avg(latency_ms))::int AS avg_latency_ms
                           FROM camera_health WHERE camera_id = c.id AND checked_at > now() - interval '24 hours') h ON true
        LEFT JOIN LATERAL (SELECT round(100.0 * count(*) FILTER (WHERE status = 'online') / nullif(count(*), 0), 1)::float AS uptime_7d
                           FROM camera_health WHERE camera_id = c.id AND checked_at > now() - interval '7 days') w ON true
        WHERE c.deleted_at IS NULL ${viewerScope(a)}
        ORDER BY CASE c.status WHEN 'offline' THEN 0 WHEN 'auth_failed' THEN 1 WHEN 'error' THEN 2 WHEN 'unstable' THEN 3 WHEN 'not_configured' THEN 4 ELSE 5 END, b.name, c.name`)).rows;
      const edgeDevices = a.permissions.has("cameras.manage")
        ? (await c.query(`SELECT d.id, d.name, b.name AS branch_name, d.status, d.last_seen_at, d.agent_version,
             (SELECT count(*)::int FROM cameras c WHERE c.edge_device_id = d.id AND c.deleted_at IS NULL) AS cameras
           FROM edge_devices d JOIN branches b ON b.id = d.branch_id WHERE d.status <> 'revoked' ORDER BY d.name`)).rows : [];
      // Recent stops people could see: what stopped, when and for how long.
      const outages = (await c.query(`
        SELECT b.name AS branch, o.kind, date_trunc('minute', o.started_at) AS started_at, CASE WHEN bool_or(o.ended_at IS NULL) THEN NULL ELSE max(o.ended_at) END AS ended_at,
               count(*)::int AS cameras, (array_agg(c.name ORDER BY c.name))[1:4] AS names
        FROM camera_outages o JOIN cameras c ON c.id = o.camera_id AND c.deleted_at IS NULL JOIN branches b ON b.id = c.branch_id
        WHERE o.started_at > now() - interval '30 days' AND (o.told_at IS NOT NULL OR o.ended_at IS NULL OR o.ended_at > o.started_at + interval '5 minutes') ${viewerScope(a)}
        GROUP BY b.name, o.kind, date_trunc('minute', o.started_at) ORDER BY 3 DESC LIMIT 20`)).rows;
      const s = (await c.query("SELECT is_active, after_min FROM outage_settings")).rows[0];
      const devices = (await c.query("SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1", [a.userId])).rows[0].n;
      return { cameras, edgeDevices, outages, outageAlert: { active: s?.is_active ?? true, afterMin: s?.after_min ?? 5, myPhones: devices, canChange: a.permissions.has("cameras.manage") } };
    });
  });

  app.put("/camera-health/alert", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const b = z.object({ active: z.boolean(), afterMin: z.union([z.literal(3), z.literal(5), z.literal(10), z.literal(30)]) }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await c.query(`INSERT INTO outage_settings (tenant_id, is_active, after_min) VALUES ($1, $2, $3)
        ON CONFLICT (tenant_id) DO UPDATE SET is_active = $2, after_min = $3, updated_at = now()`, [a.tenantId, b.active, b.afterMin]);
      await audit(c, { ...meta(req, a), action: "outage_alert.updated", targetType: "tenant", targetId: a.tenantId!, metadata: b });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- viewer camera access
  app.get("/users/:id/camera-grants", async (req) => {
    const a = requireTenantPermission(req, "users.manage");
    const { id } = idParam.parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const u = (await c.query("SELECT id, role FROM tenant_users WHERE id = $1 AND deleted_at IS NULL", [id])).rows[0];
      if (!u) throw notFound("User not found");
      const granted = (await c.query("SELECT camera_id FROM user_camera_grants WHERE user_id = $1", [id])).rows.map((r) => r.camera_id);
      return { role: u.role, allCameras: u.role === "client_admin", cameraIds: granted };
    });
  });

  app.put("/users/:id/camera-grants", async (req) => {
    const a = requireTenantPermission(req, "users.manage");
    const { id } = idParam.parse(req.params);
    const { cameraIds } = z.object({ cameraIds: z.array(uuid).max(2000) }).parse(req.body);
    const unique = [...new Set(cameraIds)];
    await db.tx(dbContext(a), async (c) => {
      const u = (await c.query("SELECT id, role FROM tenant_users WHERE id = $1 AND deleted_at IS NULL", [id])).rows[0];
      if (!u) throw notFound("User not found");
      if (u.role !== "client_viewer") throw badRequest("Administrators can see every camera; access lists apply to viewers only.", "not_a_viewer");
      const found = (await c.query("SELECT count(*)::int AS n FROM cameras WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL", [unique])).rows[0].n;
      if (found !== unique.length) throw badRequest("One or more cameras were not found.", "invalid_camera");
      const before = (await c.query("SELECT camera_id FROM user_camera_grants WHERE user_id = $1", [id])).rows.map((r) => r.camera_id as string);
      await c.query("DELETE FROM user_camera_grants WHERE user_id = $1 AND NOT (camera_id = ANY($2::uuid[]))", [id, unique]);
      await c.query(`INSERT INTO user_camera_grants (tenant_id, user_id, camera_id)
        SELECT $1, $2, unnest($3::uuid[]) ON CONFLICT DO NOTHING`, [a.tenantId, id, unique]);
      await audit(c, { ...meta(req, a), action: "user.camera_access_changed", targetType: "user", targetId: id,
        metadata: { added: unique.filter((x) => !before.includes(x)).length, removed: before.filter((x) => !unique.includes(x)).length, total: unique.length } });
      // Removed cameras: end any live session at its next check (sessions also expire within 30 min).
      for (const camId of before.filter((x) => !unique.includes(x))) {
        await c.query("DELETE FROM user_camera_favourites WHERE user_id = $1 AND camera_id = $2", [id, camId]);
      }
    });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Edge devices
  app.get("/edge-devices", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    return db.tx(dbContext(a), async (c) => ({
      devices: (await c.query(`SELECT d.id, d.name, d.branch_id, b.name AS branch_name, d.status, d.agent_version, d.hostname,
          d.last_seen_at, d.enrollment_expires_at, d.created_at,
          (SELECT count(*)::int FROM cameras c WHERE c.edge_device_id = d.id AND c.deleted_at IS NULL) AS cameras
        FROM edge_devices d JOIN branches b ON b.id = d.branch_id WHERE d.status <> 'revoked' ORDER BY d.created_at DESC`)).rows,
    }));
  });

  const newEnrollmentCode = () => {
    const raw = randomToken(15).replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 12).padEnd(12, "X");
    const code = `LM-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
    return { code, hash: sha256(normaliseCode(code)) };
  };

  app.post("/edge-devices", async (req, reply) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const body = z.object({ name: z.string().trim().min(1).max(120), branchId: uuid }).parse(req.body);
    const { code, hash } = newEnrollmentCode();
    const device = await db.tx(dbContext(a), async (c) => {
      const d = (await c.query(`INSERT INTO edge_devices (tenant_id, branch_id, name, enrollment_code_hash, enrollment_expires_at, created_by)
        VALUES ($1, $2, $3, $4, now() + interval '24 hours', $5) RETURNING id, name, enrollment_expires_at`,
        [a.tenantId, body.branchId, body.name, hash, a.userId])).rows[0];
      await audit(c, { ...meta(req, a), action: "edge_device.created", targetType: "edge_device", targetId: d.id, metadata: { name: body.name } });
      return d;
    });
    reply.status(201);
    return { device, enrollmentCode: code, apiUrl: config.APP_ORIGIN };
  });

  app.post("/edge-devices/:id/enrollment-code", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const { code, hash } = newEnrollmentCode();
    await db.tx(dbContext(a), async (c) => {
      const r = await c.query(`UPDATE edge_devices SET enrollment_code_hash = $2, enrollment_expires_at = now() + interval '24 hours'
        WHERE id = $1 AND status <> 'revoked'`, [id, hash]);
      if (!r.rowCount) throw notFound("Edge device not found");
      await audit(c, { ...meta(req, a), action: "edge_device.enrollment_code_issued", targetType: "edge_device", targetId: id });
    });
    return { enrollmentCode: code, apiUrl: config.APP_ORIGIN };
  });

  app.post("/edge-devices/:id/revoke", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const camIds = await db.tx(dbContext(a), async (c) => {
      const r = await c.query(`UPDATE edge_devices SET status = 'revoked', token_hash = NULL, enrollment_code_hash = NULL, revoked_at = now()
        WHERE id = $1 AND status <> 'revoked'`, [id]);
      if (!r.rowCount) throw notFound("Edge device not found");
      const cams = (await c.query("SELECT id FROM cameras WHERE edge_device_id = $1 AND deleted_at IS NULL", [id])).rows.map((x) => x.id as string);
      await c.query(`UPDATE cameras SET status = 'offline', last_error_code = 'edge_offline', last_error_message = 'The Edge device for this camera was revoked.'
        WHERE edge_device_id = $1 AND deleted_at IS NULL`, [id]);
      await audit(c, { ...meta(req, a), action: "edge_device.revoked", targetType: "edge_device", targetId: id, metadata: { cameras: cams.length } });
      return cams;
    });
    // Stop anything it is still publishing.
    for (const camId of camIds) for (const k of ["main", "sub"] as const) await gateway.kickReaders(streamPath(camId, k)).catch(() => 0);
    return { ok: true };
  });

  app.patch("/edge-devices/:id", async (req) => {
    const a = requireTenantPermission(req, "cameras.manage");
    const { id } = idParam.parse(req.params);
    const body = z.object({ name: z.string().trim().min(1).max(120) }).parse(req.body);
    await db.tx(dbContext(a), async (c) => {
      const r = await c.query("UPDATE edge_devices SET name = $2 WHERE id = $1 AND status <> 'revoked'", [id, body.name]);
      if (!r.rowCount) throw notFound("Edge device not found");
      await audit(c, { ...meta(req, a), action: "edge_device.renamed", targetType: "edge_device", targetId: id, metadata: { name: body.name } });
    });
    return { ok: true };
  });
}

export const normaliseCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** What the browser may see from a probe: no IP addresses beyond what the user typed, no credentials. */
function publicReport(r: ProbeReport) {
  return {
    ok: r.ok, code: r.code, message: r.message, rtspPort: r.rtspPort,
    steps: r.steps.map(({ step, ok, code, message }) => ({ step, ok, code, message })),
    main: r.main, sub: r.sub, device: r.device,
    onvifProfiles: r.onvifProfiles.map(({ token, name, encoding, width, height, fps, streamPath: p }) => ({ token, name, encoding, width, height, fps, streamPath: p })),
    checkedAt: r.checkedAt,
  };
}

