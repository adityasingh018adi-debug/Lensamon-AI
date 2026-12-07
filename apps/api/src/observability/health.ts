/**
 * Dependency checks shared by GET /api/health (load balancers, Docker, uptime monitors) and the
 * Super Admin system status page. Every value is a real check; nothing is assumed.
 *
 * Email is checked by connecting and authenticating to the SMTP server (no message is sent).
 * That costs a network round trip, so the result is cached for 5 minutes; Docker calls /api/health
 * every 15 seconds.
 */
import type { Deps } from "../app.js";

export type CheckResult = "ok" | "down" | "not_configured" | "unknown";
const within = <T>(p: Promise<T>, ms: number, fallback: T) =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms).unref())]);

let emailCache: { at: number; value: CheckResult } | null = null;

export async function runHealthChecks(d: Pick<Deps, "db" | "redis" | "gateway" | "config" | "objects" | "mailer">) {
  const checks: Record<string, CheckResult> = {};
  checks.database = await d.db.pool.query("SELECT 1").then(() => "ok" as const, () => "down" as const);
  checks.redis = !d.redis ? "not_configured" : await d.redis.ping().then(() => "ok" as const, () => "down" as const);
  // The rest are reported only: the API itself stays healthy without them.
  checks.media_gateway = !d.gateway.enabled ? "not_configured"
    : await within(d.gateway.listConfiguredPaths("cam/").then(() => "ok" as const, () => "down" as const), 2000, "down");
  if (!d.config.AI_SERVICE_TOKEN) checks.ai_service = "not_configured";
  else if (!d.config.AI_SERVICE_URL) checks.ai_service = "unknown";
  else checks.ai_service = await fetch(`${d.config.AI_SERVICE_URL.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(2000) })
    .then((r) => (r.ok ? "ok" as const : "down" as const), () => "down" as const);
  checks.object_storage = !d.objects ? "not_configured"
    : await within(d.objects.check().then(() => "ok" as const, () => "down" as const), 2000, "down");
  if (!d.mailer.delivers || !d.mailer.check) checks.email = "not_configured";
  else if (emailCache && Date.now() - emailCache.at < 300_000) checks.email = emailCache.value;
  else {
    checks.email = await within(d.mailer.check().then(() => "ok" as const, () => "down" as const), 5000, "down");
    emailCache = { at: Date.now(), value: checks.email };
  }
  const healthy = checks.database === "ok" && checks.redis !== "down";
  return { healthy, checks };
}

/** Tests only. */
export const resetHealthCache = () => { emailCache = null; };
