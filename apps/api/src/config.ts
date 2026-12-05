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
  return { ...c, cookieSecure: c.COOKIE_SECURE ?? c.NODE_ENV === "production" };
}
