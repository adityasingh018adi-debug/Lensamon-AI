import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_HOST: z.string().default("127.0.0.1"),
  API_PORT: z.coerce.number().int().default(4000),
  /** Public origin of the web app, e.g. https://app.lensmon.ai. Used for Origin checks and links. */
  APP_ORIGIN: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL (runtime role lensmon_app) is required"),
  REDIS_URL: z.string().optional(),
  /** ≥32 random bytes, base64. Used to derive CSRF tokens. */
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  /** Comma-separated "version:base64key" (32-byte keys) for camera credential encryption. Highest version encrypts. */
  CREDENTIALS_ENCRYPTION_KEYS: z.string().min(1),
  COOKIE_SECURE: bool.optional(),
  TRUST_PROXY: bool.default(false),
  DEMO_MODE: bool.default(false),
  EMAIL_PROVIDER: z.enum(["console", "smtp", "none"]).default("console"),
  EMAIL_FROM: z.string().default("Lensmon AI <no-reply@localhost>"),
  SMTP_URL: z.string().optional(),
  // --- Media gateway (MediaMTX) ---------------------------------------------------------------
  /** Turns on live video. When false, cameras can still be added and tested, but not watched. */
  MEDIA_GATEWAY_ENABLED: bool.default(false),
  /** MediaMTX control API (internal network only). */
  MEDIAMTX_API_URL: z.string().url().default("http://127.0.0.1:9997"),
  MEDIAMTX_API_USER: z.string().min(3).default("lensmon-api"),
  MEDIAMTX_API_PASSWORD: z.string().optional(),
  /** Shared secret MediaMTX sends (as ?key=) when it asks the API to authorise a viewer or publisher. */
  MEDIA_HOOK_SECRET: z.string().optional(),
  /** Signs short-lived playback tokens. ≥32 random characters. */
  MEDIA_TOKEN_SECRET: z.string().optional(),
  /** Browser-facing WebRTC (WHEP) base URL, e.g. https://media.lensmon.ai */
  MEDIA_PUBLIC_WEBRTC_URL: z.string().url().default("http://localhost:8889"),
  /** RTSP URL where Edge devices publish and the health worker reads, e.g. rtsps://media.lensmon.ai:8322 */
  MEDIA_RTSP_INGEST_URL: z.string().default("rtsp://127.0.0.1:8554"),
  // --- AI inference service ---------------------------------------------------------------------
  /** Shared secret the AI service sends to /api/internal/ai/* and uses to read streams. Unset = AI off. */
  AI_SERVICE_TOKEN: z.string().optional(),
  /** Where the API reaches the AI service's /health (internal network), for the status page. */
  AI_SERVICE_URL: z.string().url().optional(),
  // --- Razorpay (online payments) ---------------------------------------------------------------
  /** Public key id (rzp_test_… or rzp_live_…). Unset = online payment is off; the UI says so. */
  RAZORPAY_KEY_ID: z.string().regex(/^rzp_(test|live)_[A-Za-z0-9]+$/, "RAZORPAY_KEY_ID must look like rzp_test_… or rzp_live_…").optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  /** Secret set on the Razorpay webhook (Dashboard → Webhooks). Required with the keys. */
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  /** Override only for tests / a local stub. */
  RAZORPAY_API_URL: z.string().url().default("https://api.razorpay.com/v1"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type Config = z.infer<typeof schema> & { cookieSecure: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${msg}`);
  }
  const c = parsed.data;
  if (c.NODE_ENV === "production") {
    if (c.DEMO_MODE) throw new Error("DEMO_MODE must be false in production");
    if (c.COOKIE_SECURE === false) throw new Error("COOKIE_SECURE cannot be false in production");
    if (c.EMAIL_PROVIDER === "console") throw new Error("EMAIL_PROVIDER=console is not allowed in production");
  }
  if (c.MEDIA_GATEWAY_ENABLED) {
    for (const k of ["MEDIAMTX_API_PASSWORD", "MEDIA_HOOK_SECRET", "MEDIA_TOKEN_SECRET"] as const) {
      if (!c[k] || c[k]!.length < 24) throw new Error(`${k} (at least 24 characters) is required when MEDIA_GATEWAY_ENABLED=true`);
    }
  }
  if (c.AI_SERVICE_TOKEN !== undefined && c.AI_SERVICE_TOKEN.length < 24) {
    throw new Error("AI_SERVICE_TOKEN must be at least 24 characters");
  }
  if (c.RAZORPAY_KEY_ID) {
    if (!c.RAZORPAY_KEY_SECRET || c.RAZORPAY_KEY_SECRET.length < 12) throw new Error("RAZORPAY_KEY_SECRET is required with RAZORPAY_KEY_ID");
    if (!c.RAZORPAY_WEBHOOK_SECRET || c.RAZORPAY_WEBHOOK_SECRET.length < 12) throw new Error("RAZORPAY_WEBHOOK_SECRET (at least 12 characters) is required with RAZORPAY_KEY_ID");
    if (c.NODE_ENV === "production" && c.RAZORPAY_API_URL !== "https://api.razorpay.com/v1") throw new Error("RAZORPAY_API_URL cannot be overridden in production");
  }
  return { ...c, cookieSecure: c.COOKIE_SECURE ?? c.NODE_ENV === "production" };
}
