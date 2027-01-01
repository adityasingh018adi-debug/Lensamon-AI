import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { Redis } from "ioredis";
import { ZodError } from "zod";
import type { Config } from "./config.js";
import { createDb, type Db } from "./db.js";
import { HttpError } from "./lib/errors.js";
import { createMailer, type Mailer } from "./lib/mailer.js";
import { SettingsStore } from "./lib/settings.js";
import { CredentialVault } from "./security/credentials.js";
import authPlugin from "./auth/plugin.js";
import authRoutes from "./routes/auth.js";
import platformRoutes from "./routes/platform.js";
import systemRoutes from "./routes/system.js";
import tenantRoutes from "./routes/tenant.js";
import publicRoutes from "./routes/public.js";
import cameraRoutes from "./routes/cameras.js";
import edgeRoutes from "./routes/edge.js";
import mediaHookRoutes from "./routes/media-hook.js";
import aiRoutes from "./routes/ai.js";
import monitoringRoutes from "./routes/monitoring.js";
import aiInternalRoutes from "./routes/ai-internal.js";
import { billingTenantRoutes, billingPlatformRoutes, razorpayWebhookRoutes } from "./routes/billing.js";
import { tenantReportRoutes, platformReportRoutes } from "./routes/reports.js";
import hygieneRoutes from "./routes/hygiene.js";
import pushRoutes from "./routes/push.js";
import summaryRoutes from "./routes/summary.js";
import taskRoutes from "./routes/tasks.js";
import cameraRoundRoutes from "./routes/camera-round.js";
import { supportTenantRoutes, supportPlatformRoutes } from "./routes/support.js";
import { privacyAuthRoutes, privacyPlatformRoutes, privacyTenantRoutes } from "./routes/privacy.js";
import { HttpRazorpay, type RazorpayClient } from "./billing/razorpay.js";
import { DisabledGateway, MediaMtxGateway, type Gateway } from "./media/gateway.js";
import { probeCamera, type ProbeInput, type ProbeOptions, type ProbeReport } from "./cameras/probe.js";
import type { Registry } from "prom-client";
import { createMetrics, instrumentFastify } from "./observability/metrics.js";
import { reportError } from "./observability/errors.js";
import { trainingRoutes } from "./routes/training.js";
import { createDetect, createLiveBoxes, type Detect, type LiveBoxes } from "./ai/check.js";
import { grabFrame, type Grab } from "./hygiene/capture.js";
import { createObjectStore, type ObjectStore } from "./storage/objects.js";
import { checkCameraEndpoint, type EndpointCheck } from "./security/ssrf.js";

/** Network access for camera checks. Injectable so tests never touch real networks. */
export type CameraNet = {
  probe: (input: ProbeInput, opts: ProbeOptions) => Promise<ProbeReport>;
  resolve?: (host: string) => Promise<string[]>;
  checkEndpoint: (host: string, port: number) => Promise<EndpointCheck>;
};

export type Deps = {
  config: Config;
  db: Db;
  settings: SettingsStore;
  mailer: Mailer;
  vault: CredentialVault;
  redis: Redis | null;
  gateway: Gateway;
  cameraNet: CameraNet;
  /** Null when Razorpay keys are not configured: checkout is then unavailable. */
  razorpay: RazorpayClient | null;
  /** Null when evidence is stored in PostgreSQL (STORAGE_DRIVER=db). */
  objects: ObjectStore | null;
  /** Takes one still picture from the media gateway. */
  grab: Grab;
  /** Runs the AI detector on one picture. Null when the AI service is not configured. */
  detect: Detect | null;
  /** Newest AI boxes per camera for the live view. Null when the AI service is not configured. */
  liveBoxes: LiveBoxes | null;
};

declare module "fastify" {
  interface FastifyInstance {
    deps: Deps;
    /** Every route registered (method + URL), used by the security test suite to cover all of them. */
    routeInventory: { method: string; url: string }[];
    /** Prometheus registry; served on METRICS_PORT by server.ts, never by the API itself. */
    metricsRegistry: Registry;
  }
}

export async function buildApp(config: Config, overrides: Partial<Deps> = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.NODE_ENV === "test" ? false : {
      level: config.LOG_LEVEL,
      // The media gateway sends its key in the address: never write it to the log.
      serializers: { req: (r: { method: string; url: string; host?: string; ip?: string }) => ({ method: r.method, url: r.url.replace(/([?&]key=)[^&]*/g, "$1[hidden]"), host: r.host, remoteAddress: r.ip }) },
      redact: ["req.headers.cookie", "req.headers.authorization", "req.headers['x-csrf-token']", "req.headers['x-otp']", "res.headers['set-cookie']"],
    },
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 256 * 1024,
  });

  const db = overrides.db ?? createDb(config.DATABASE_URL);
  const redis = overrides.redis !== undefined ? overrides.redis
    : config.REDIS_URL ? new Redis(config.REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 2 }) : null;
  const mailer = overrides.mailer ?? createMailer(config, app.log);

  app.decorate("deps", {
    config,
    db,
    redis,
    mailer,
    settings: overrides.settings ?? new SettingsStore(db),
    vault: overrides.vault ?? new CredentialVault(config.CREDENTIALS_ENCRYPTION_KEYS),
    gateway: overrides.gateway ?? (config.MEDIA_GATEWAY_ENABLED
      ? new MediaMtxGateway(config.MEDIAMTX_API_URL, config.MEDIAMTX_API_USER, config.MEDIAMTX_API_PASSWORD!)
      : new DisabledGateway()),
    razorpay: overrides.razorpay !== undefined ? overrides.razorpay
      : config.RAZORPAY_KEY_ID ? new HttpRazorpay(config.RAZORPAY_KEY_ID, config.RAZORPAY_KEY_SECRET!, config.RAZORPAY_API_URL) : null,
    objects: overrides.objects !== undefined ? overrides.objects : createObjectStore(config),
    grab: overrides.grab ?? grabFrame,
    detect: overrides.detect !== undefined ? overrides.detect : createDetect(config.AI_SERVICE_URL, config.AI_SERVICE_TOKEN),
    liveBoxes: overrides.liveBoxes !== undefined ? overrides.liveBoxes : createLiveBoxes(config.AI_SERVICE_URL, config.AI_SERVICE_TOKEN),
    cameraNet: overrides.cameraNet ?? {
      probe: (input, opts) => probeCamera(input, opts),
      checkEndpoint: (host, port) => checkCameraEndpoint(host, port),
    },
  });

  const { registry } = createMetrics("api", config.APP_RELEASE);
  app.decorate("metricsRegistry", registry);
  instrumentFastify(app, registry, db);

  const inventory: { method: string; url: string }[] = [];
  app.decorate("routeInventory", inventory);
  app.addHook("onRoute", (r) => {
    for (const m of [r.method].flat()) if (m !== "HEAD") inventory.push({ method: m, url: r.url });
  });

  app.addHook("onClose", async () => {
    if (!overrides.db) await db.close();
    if (redis && overrides.redis === undefined) redis.disconnect();
  });

  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: "same-site" },
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: "1 minute",
    ...(redis ? { redis } : {}),
    keyGenerator: (req) => req.ip,
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: { code: "validation_failed", message: "Some fields are invalid.",
          details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) },
      });
    }
    const e = err as { code?: string; statusCode?: number; constraint?: string; message?: string };
    if (e.statusCode === 429) {
      return reply.status(429).send({ error: { code: "rate_limited", message: "Too many requests. Please wait and try again." } });
    }
    if (e.code === "23505") return reply.status(409).send({ error: { code: "duplicate", message: "A record with these details already exists.", details: e.constraint } });
    if (e.code === "23503") return reply.status(400).send({ error: { code: "invalid_reference", message: "A referenced record does not exist." } });
    if (e.code === "23514" || e.code === "22P02") return reply.status(400).send({ error: { code: "invalid_value", message: "A value is not allowed." } });
    if (e.code === "42501") return reply.status(403).send({ error: { code: "forbidden", message: "You do not have permission to do this" } });
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: { code: "bad_request", message: e.message ?? "Bad request" } });
    }
    req.log.error({ err }, "unhandled error");
    reportError(err, { route: req.routeOptions?.url, method: req.method });
    return reply.status(500).send({ error: { code: "internal", message: "Something went wrong. Please try again." } });
  });

  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: "not_found", message: "Not found" } }));

  await app.register(authPlugin);
  await app.register(publicRoutes);
  await app.register(authRoutes, { prefix: "/api/auth" });
  await app.register(platformRoutes, { prefix: "/api/platform" });
  await app.register(systemRoutes, { prefix: "/api/platform/system" });
  await app.register(tenantRoutes, { prefix: "/api/tenant" });
  await app.register(cameraRoutes, { prefix: "/api/tenant" });
  await app.register(edgeRoutes, { prefix: "/api/edge/v1" });
  await app.register(mediaHookRoutes, { prefix: "/api/internal/media" });
  await app.register(aiRoutes, { prefix: "/api/tenant" });
  await app.register(monitoringRoutes, { prefix: "/api/tenant" });
  await app.register(aiInternalRoutes, { prefix: "/api/internal/ai" });
  await app.register(billingTenantRoutes, { prefix: "/api/tenant/billing" });
  await app.register(billingPlatformRoutes, { prefix: "/api/platform/billing" });
  await app.register(razorpayWebhookRoutes, { prefix: "/api/webhooks" });
  await app.register(tenantReportRoutes, { prefix: "/api/tenant/reports" });
  await app.register(platformReportRoutes, { prefix: "/api/platform/reports" });
  await app.register(hygieneRoutes, { prefix: "/api/tenant/hygiene" });
  await app.register(taskRoutes, { prefix: "/api/tenant/tasks" });
  await app.register(cameraRoundRoutes, { prefix: "/api/tenant/camera-round" });
  await app.register(summaryRoutes, { prefix: "/api/tenant/summary" });
  await app.register(pushRoutes, { prefix: "/api/tenant/push" });
  await app.register(trainingRoutes, { prefix: "/api/tenant/training" });
  await app.register(supportTenantRoutes, { prefix: "/api/tenant/support" });
  await app.register(supportPlatformRoutes, { prefix: "/api/platform/support" });
  await app.register(privacyTenantRoutes, { prefix: "/api/tenant/privacy" });
  await app.register(privacyAuthRoutes, { prefix: "/api/auth" });
  await app.register(privacyPlatformRoutes, { prefix: "/api/platform/privacy" });
  return app;
}
