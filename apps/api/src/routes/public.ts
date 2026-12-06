import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ANON_CONTEXT } from "../db.js";

export default async function publicRoutes(app: FastifyInstance) {
  const { db, redis, gateway, config } = app.deps;

  /** Liveness + dependency health. Reports real checks only. */
  app.get("/api/health", { config: { rateLimit: false } }, async (_req, reply) => {
    const checks: Record<string, "ok" | "down" | "not_configured" | "unknown"> = {};
    try {
      await db.pool.query("SELECT 1");
      checks.database = "ok";
    } catch {
      checks.database = "down";
    }
    if (!redis) checks.redis = "not_configured";
    else checks.redis = await redis.ping().then(() => "ok" as const, () => "down" as const);
    // Reported only; live video being down does not make the API itself unhealthy.
    if (!gateway.enabled) checks.media_gateway = "not_configured";
    else checks.media_gateway = await Promise.race([
      gateway.listConfiguredPaths("cam/").then(() => "ok" as const, () => "down" as const),
      new Promise<"down">((r) => setTimeout(() => r("down"), 2000).unref()),
    ]);
    if (!config.AI_SERVICE_TOKEN) checks.ai_service = "not_configured";
    else if (!config.AI_SERVICE_URL) checks.ai_service = "unknown"; // AI on, but no URL to check it
    else checks.ai_service = await fetch(`${config.AI_SERVICE_URL.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(2000) })
      .then((r) => (r.ok ? "ok" as const : "down" as const), () => "down" as const);
    const healthy = checks.database === "ok" && checks.redis !== "down";
    reply.status(healthy ? 200 : 503);
    return { status: healthy ? "ok" : "degraded", checks, time: new Date().toISOString() };
  });

  /** Public pricing (only active, public plans; prices in paise). */
  app.get("/api/public/plans", async () => {
    const r = await db.tx(ANON_CONTEXT, (c) =>
      c.query(`SELECT code, name, description, camera_limit, price_monthly_paise, price_quarterly_paise, price_yearly_paise,
                      currency, features, trial_days, is_custom
               FROM subscription_plans WHERE is_active AND is_public ORDER BY sort_order`));
    return { plans: r.rows };
  });

  app.post("/api/public/demo-requests", {
    config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
  }, async (req, reply) => {
    const body = z.object({
      fullName: z.string().trim().min(1).max(120),
      company: z.string().trim().min(1).max(160),
      email: z.string().trim().toLowerCase().email().max(254),
      phone: z.string().trim().max(30).optional().or(z.literal("")),
      cameraCount: z.coerce.number().int().min(1).max(100000).optional(),
      message: z.string().trim().max(2000).optional().or(z.literal("")),
    }).parse(req.body);
    await db.tx(ANON_CONTEXT, (c) => c.query(
      `INSERT INTO demo_requests (full_name, company, email, phone, camera_count, message, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [body.fullName, body.company, body.email, body.phone || null, body.cameraCount ?? null, body.message || null, req.ip]));
    reply.status(201);
    return { ok: true };
  });
}
