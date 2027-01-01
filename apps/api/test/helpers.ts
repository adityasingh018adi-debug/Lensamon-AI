import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { randomUUID } from "node:crypto";
import { buildApp, type Deps } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createDb, SYSTEM_CONTEXT, type Db } from "../src/db.js";
import { ConsoleMailer } from "../src/lib/mailer.js";
import { hashPassword } from "../src/security/passwords.js";
import { CredentialVault } from "../src/security/credentials.js";
import { newTotpSecret, sealTotpSecret, totpCode } from "../src/security/totp.js";
import { TEST_DATABASE_URL } from "./env.js";

export const PASSWORD = "Correct-Horse-42";
export const ORIGIN = "http://localhost:3000";

export type TestCtx = { app: FastifyInstance; db: Db; mailer: ConsoleMailer };

export async function makeApp(opts: { env?: Record<string, string>; overrides?: Partial<Deps> } = {}): Promise<TestCtx> {
  const config = loadConfig({
    ...opts.env,
    NODE_ENV: "test",
    DATABASE_URL: TEST_DATABASE_URL,
    SESSION_SECRET: "test-session-secret-test-session-secret-0123456789",
    CREDENTIALS_ENCRYPTION_KEYS: `1:${Buffer.alloc(32, 7).toString("base64")}`,
    APP_ORIGIN: ORIGIN,
    EMAIL_PROVIDER: "console",
  });
  const db = createDb(TEST_DATABASE_URL);
  const mailer = new ConsoleMailer();
  const app = await buildApp(config, { db, mailer, redis: null, ...opts.overrides });
  await app.ready();
  return { app, db, mailer };
}

let ipCounter = 10;
/** A browser-like client: keeps the session cookie and CSRF token, and has its own IP. */
export class Agent {
  cookie: string | null = null;
  csrf: string | null = null;
  readonly ip = `10.9.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;
  private email: string | null = null;
  constructor(private app: FastifyInstance) {}

  async request(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: unknown, opts: { csrf?: boolean; origin?: string; otp?: string } = {}): Promise<LightMyRequestResponse> {
    const headers: Record<string, string> = { origin: opts.origin ?? ORIGIN };
    if (this.cookie) headers.cookie = this.cookie;
    if (this.csrf && opts.csrf !== false && method !== "GET") headers["x-csrf-token"] = this.csrf;
    if (opts.otp) headers["x-otp"] = opts.otp;
    const res = await this.app.inject({ method, url, payload: body as object | undefined, headers, remoteAddress: this.ip });
    const set = res.headers["set-cookie"];
    const list = Array.isArray(set) ? set : set ? [set] : [];
    for (const c of list) {
      const [pair] = c.split(";");
      if (pair!.startsWith("lm_session=")) this.cookie = pair!.endsWith("=") ? null : pair!;
    }
    // Like the web app: answer a request for a fresh code. Tests that check the code itself pass `otp`.
    const t = this.email ? TOTP_USERS.get(this.email) : undefined;
    if (opts.otp === undefined && t && res.statusCode === 403 && res.json().error?.code === "otp_required") {
      await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE tenant_users SET totp_last_step = NULL WHERE email = $1", [this.email]));
      return this.request(method, url, body, { ...opts, otp: totpCode(t.secret) });
    }
    return res;
  }

  get = (url: string) => this.request("GET", url);
  post = (url: string, body?: unknown, opts?: { csrf?: boolean; origin?: string; otp?: string }) => this.request("POST", url, body ?? {}, opts);
  patch = (url: string, body: unknown) => this.request("PATCH", url, body);
  put = (url: string, body: unknown) => this.request("PUT", url, body);
  del = (url: string) => this.request("DELETE", url);

  async login(email: string, password = PASSWORD) {
    let res = await this.post("/api/auth/login", { email, password });
    if (res.statusCode === 200 && res.json().mfaRequired) {
      const t = TOTP_USERS.get(email.toLowerCase());
      if (!t) throw new Error(`${email} has 2FA on but the test does not know its secret`);
      // Tests sign in many times within one 30 s step; a code is accepted once, so forget the last step.
      await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE tenant_users SET totp_last_step = NULL WHERE email = $1", [email]));
      res = await this.post("/api/auth/login/2fa", { challenge: res.json().challenge, code: totpCode(t.secret) });
    }
    if (res.statusCode !== 200) throw new Error(`login failed for ${email}: ${res.statusCode} ${res.body}`);
    this.csrf = res.json().csrfToken;
    this.email = email.toLowerCase();
    return this;
  }
}

/** Users with 2FA turned on by the helpers, so Agent.login can answer the second step. */
const TOTP_USERS = new Map<string, { secret: string; db: Db }>();
const testVault = new CredentialVault(`1:${Buffer.alloc(32, 7).toString("base64")}`);

/** Turns on 2FA for a user directly in the DB (same vault key as makeApp). Returns the secret. */
export async function enableTotp(db: Db, email: string, secret = newTotpSecret()) {
  await db.tx(SYSTEM_CONTEXT, async (c) => {
    const u = (await c.query("SELECT id FROM tenant_users WHERE email = $1 AND deleted_at IS NULL", [email])).rows[0];
    await c.query("UPDATE tenant_users SET totp_secret_enc = $2, totp_enabled = true, totp_enabled_at = now(), totp_last_step = NULL WHERE id = $1",
      [u.id, sealTotpSecret(testVault, u.id, secret)]);
  });
  TOTP_USERS.set(email.toLowerCase(), { secret, db });
  return secret;
}

/** Super Admins must use 2FA (platform default), so test owners are created with it on. The newest one is the platform owner. */
export async function createSuperAdmin(db: Db, email = `owner-${randomUUID().slice(0, 8)}@lensmon.test`, opts: { totp?: boolean; owner?: boolean } = {}) {
  const hash = await hashPassword(PASSWORD);
  await db.tx(SYSTEM_CONTEXT, async (c) => {
    const u = (await c.query(
      "INSERT INTO tenant_users (tenant_id, role, email, full_name, password_hash, status) VALUES (NULL, 'super_admin', $1, 'Owner', $2, 'active') RETURNING id",
      [email, hash])).rows[0];
    if (opts.owner !== false) await c.query("INSERT INTO platform_owner (user_id) VALUES ($1) ON CONFLICT (only_one) DO UPDATE SET user_id = $1", [u.id]);
  });
  if (opts.totp !== false) await enableTotp(db, email);
  return email;
}

/** Creates a tenant with an active admin, a viewer and one branch directly in the DB. */
export async function createTenant(db: Db, label: string) {
  const hash = await hashPassword(PASSWORD);
  const tag = `${label}-${randomUUID().slice(0, 6)}`.toLowerCase();
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    const t = (await c.query("INSERT INTO tenants (name, slug) VALUES ($1, $2) RETURNING id, slug", [`${label} Co`, tag])).rows[0];
    const admin = (await c.query(
      "INSERT INTO tenant_users (tenant_id, role, email, full_name, password_hash, status, is_owner) VALUES ($1, 'client_admin', $2, $3, $4, 'active', true) RETURNING id, email",
      [t.id, `admin@${tag}.test`, `${label} Admin`, hash])).rows[0];
    const viewer = (await c.query(
      "INSERT INTO tenant_users (tenant_id, role, email, full_name, password_hash, status) VALUES ($1, 'client_viewer', $2, $3, $4, 'active') RETURNING id, email",
      [t.id, `viewer@${tag}.test`, `${label} Viewer`, hash])).rows[0];
    const branch = (await c.query("INSERT INTO branches (tenant_id, name) VALUES ($1, $2) RETURNING id", [t.id, `${label} HQ`])).rows[0];
    const plan = (await c.query("SELECT id FROM subscription_plans WHERE code = 'starter'")).rows[0];
    await c.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, camera_limit, price_paise, current_period_start, current_period_end)
       VALUES ($1, $2, 'active', 'monthly', 4, 99900, now(), now() + interval '30 days')`, [t.id, plan.id]);
    return { id: t.id as string, slug: t.slug as string, adminId: admin.id as string, adminEmail: admin.email as string,
      viewerId: viewer.id as string, viewerEmail: viewer.email as string, branchId: branch.id as string };
  });
}

export const linkToken = (text: string) => decodeURIComponent(/token=([^\s&]+)/.exec(text)![1]!);
