/** One platform owner, fresh codes for sensitive actions, the security page, and "where I am signed in". */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { deviceName } from "../src/lib/device.js";
import { totpCode } from "../src/security/totp.js";
import { TEST_DATABASE_URL } from "./env.js";
import { Agent, createSuperAdmin, createTenant, enableTotp, makeApp, PASSWORD, type TestCtx } from "./helpers.js";

let t: TestCtx;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t.app.close(); await t.db.close(); });
const sql = async (q: string, p: unknown[] = []) => (await t.db.tx(SYSTEM_CONTEXT, (c) => c.query(q, p))).rows;
const forget = (email: string) => sql("UPDATE tenant_users SET totp_last_step = NULL WHERE email = $1", [email]);
const client = (email = `boss-${randomUUID().slice(0, 8)}@client.test`) => ({
  name: `Client ${randomUUID().slice(0, 6)}`, admin: { fullName: "Boss", email }, subscription: { planCode: "starter", billingCycle: "monthly", mode: "trial" } });

describe("creating a client", () => {
  it("needs a fresh code from the owner's phone: none, wrong and re-used codes are refused", async () => {
    const email = await createSuperAdmin(t.db), secret = await enableTotp(t.db, email);
    const owner = await new Agent(t.app).login(email);
    expect((await owner.get("/api/auth/me")).json().user.isOwner).toBe(true);
    const c = client();
    const none = await owner.post("/api/platform/tenants", c, { otp: "" });
    expect([none.statusCode, none.json().error.code]).toEqual([403, "otp_required"]);
    const wrong = await owner.post("/api/platform/tenants", c, { otp: "000000" });
    expect([wrong.statusCode, wrong.json().error.code]).toEqual([403, "otp_invalid"]);
    expect((await owner.get("/api/platform/security")).json().attempts[0]).toMatchObject({ email, ip: owner.ip, reason: "bad_action_code" });
    await forget(email);
    const code = totpCode(secret);
    expect((await owner.post("/api/platform/tenants", c, { otp: code })).statusCode).toBe(201);
    expect((await owner.post("/api/platform/tenants", client(), { otp: code })).json().error.code).toBe("otp_invalid");
    expect(await sql("SELECT count(*)::int AS n FROM tenants WHERE name = $1", [c.name])).toEqual([{ n: 1 }]);
    expect(t.mailer.outbox.some((m) => m.to === email && /new client created/.test(m.subject))).toBe(true);
  });

  it("is refused for any other Super Admin, even with a right code", async () => {
    await createSuperAdmin(t.db);
    const second = await createSuperAdmin(t.db, undefined, { owner: false });
    const a = await new Agent(t.app).login(second), c = client();
    const res = await a.post("/api/platform/tenants", c);
    expect([res.statusCode, res.json().error.code]).toEqual([403, "owner_only"]);
    expect(await sql("SELECT 1 FROM tenants WHERE name = $1", [c.name])).toEqual([]);
    expect((await a.get("/api/auth/me")).json().user.isOwner).toBe(false);
    await expect(sql("INSERT INTO platform_owner (user_id) SELECT id FROM tenant_users WHERE email = $1", [second])).rejects.toThrow(/duplicate key/);
  });

  it("guessing codes with a stolen session locks the code check, also for the right code", async () => {
    const email = await createSuperAdmin(t.db), secret = await enableTotp(t.db, email);
    const thief = await new Agent(t.app).login(email);
    for (let i = 0; i < 5; i++) expect((await thief.post("/api/platform/tenants", client(), { otp: "111111" })).statusCode).toBe(403);
    await forget(email);
    expect((await thief.post("/api/platform/tenants", client(), { otp: totpCode(secret) })).statusCode).toBe(429);
  });

  it("the other ways to take over a client, and the sign-in rules, need a code too", async () => {
    const T = await createTenant(t.db, "Guard");
    const owner = await new Agent(t.app).login(await createSuperAdmin(t.db));
    const P = `/api/platform/tenants/${T.id}`, none = { otp: "" };
    for (const r of [
      await owner.post(`${P}/delete`, { confirmSlug: T.slug }, none), await owner.post(`${P}/users/${T.viewerId}/2fa/reset`, {}, none),
      await owner.post(`${P}/users/${T.viewerId}/make-owner`, {}, none), await owner.post(`${P}/invitations`, { fullName: "X", email: "x@evil.test" }, none),
      await owner.request("PUT", "/api/platform/settings/security.require_2fa_super_admin", { value: 0 }, none),
      await owner.request("PUT", "/api/platform/settings/audit.retention_days", { value: 400 }, none),
    ]) expect(r.json().error?.code).toBe("otp_required");
    expect(await sql("SELECT deleted_at FROM tenants WHERE id = $1", [T.id])).toEqual([{ deleted_at: null }]);
  });

  it("the sign-in lock cannot be switched off by a wrong number", async () => {
    const owner = await new Agent(t.app).login(await createSuperAdmin(t.db));
    for (const [k, v] of [["max_failed_logins", 100000], ["max_failed_logins", 0], ["lockout_minutes", 0], ["session_idle_minutes", 0], ["session_absolute_hours", 9999]] as const) {
      expect((await owner.put(`/api/platform/settings/security.${k}`, { value: v })).json().error.code).toBe("out_of_range");
    }
  });

  it("the server command refuses a second Super Admin, and --replace switches the old one off", async () => {
    const old = await createSuperAdmin(t.db), a = await new Agent(t.app).login(old);
    const next = `next-${randomUUID().slice(0, 8)}@lensmon.test`;
    const run = (...args: string[]) => execFileSync("npx", ["tsx", "scripts/create-super-admin.ts", ...args], { stdio: "pipe",
      env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, SUPER_ADMIN_EMAIL: next, SUPER_ADMIN_NAME: "Next", SUPER_ADMIN_PASSWORD: PASSWORD } }).toString();
    expect(() => run()).toThrow(/only one is allowed/);
    expect(await sql("SELECT 1 FROM tenant_users WHERE email = $1", [next])).toEqual([]);
    expect(run("--replace")).toMatch(/created.*switched off/);
    expect((await a.get("/api/platform/overview")).statusCode).toBe(401);
    expect(await sql("SELECT u.email FROM platform_owner o JOIN tenant_users u ON u.id = o.user_id")).toEqual([{ email: next }]);
    expect(await sql("SELECT status FROM tenant_users WHERE email = $1", [old])).toEqual([{ status: "disabled" }]);
  });
});

describe("security page and audit log", () => {
  it("shows failed sign-ins with address and reason, and never a password or code", async () => {
    const T = await createTenant(t.db, "Log");
    const email = await createSuperAdmin(t.db), owner = await new Agent(t.app).login(email);
    const thief = new Agent(t.app);
    await thief.post("/api/auth/login", { email: T.adminEmail, password: "Guess-Secret-99" });
    const res = await owner.get("/api/platform/security"), d = res.json();
    expect(d.attempts[0]).toMatchObject({ email: T.adminEmail, ip: thief.ip, success: false, reason: "bad_password" });
    expect(d.attempts.every((x: { success: boolean }) => !x.success)).toBe(true);
    expect(d.counts.failed_24h).toBeGreaterThan(0);
    expect(d.admins.filter((x: { is_owner: boolean }) => x.is_owner).map((x: { email: string }) => x.email)).toEqual([email]);
    expect(res.body).not.toMatch(/Guess-Secret|password_hash|totp_secret|token/);
    expect((await owner.get("/api/platform/security?show=all")).json().attempts.some((x: { success: boolean }) => x.success)).toBe(true);
  });

  it("the audit log can be searched, filtered and paged without gaps", async () => {
    const owner = await new Agent(t.app).login(await createSuperAdmin(t.db));
    const c = client();
    await owner.post("/api/platform/tenants", c);
    const get = async (q: string) => (await owner.get(`/api/platform/audit-logs?${q}`)).json() as { logs: { id: string; action: string }[]; more: boolean };
    expect((await get(`q=${encodeURIComponent(c.name)}`)).logs.map((l) => l.action)).toContain("platform.tenant_created");
    expect((await get("kind=sign_in")).logs.every((l) => l.action.startsWith("auth."))).toBe(true);
    expect((await get("kind=clients")).logs.length).toBeGreaterThan(0);
    expect((await get("q=%25")).logs).toEqual([]);
    const all = (await get("limit=6")).logs.map((l) => l.id), one = await get("limit=3"), two = await get(`limit=3&before=${one.logs[2]!.id}`);
    expect([...one.logs, ...two.logs].map((l) => l.id)).toEqual(all);
    await expect(t.db.tx({ tenantId: null, userId: null, isPlatformAdmin: true }, (x) => x.query("DELETE FROM audit_logs"))).rejects.toThrow(/permission denied/);
  });
});

describe("where I am signed in", () => {
  it("lists only my devices and signs them out; other people's ids do nothing", async () => {
    const T = await createTenant(t.db, "Dev");
    const here = await new Agent(t.app).login(T.adminEmail), phone = await new Agent(t.app).login(T.adminEmail), third = await new Agent(t.app).login(T.adminEmail);
    const viewer = await new Agent(t.app).login(T.viewerEmail);
    const list = (await here.get("/api/auth/sessions")).json().sessions as { id: string; ip: string; current: boolean }[];
    expect(list).toHaveLength(3);
    expect(list.filter((s) => s.current).map((s) => s.ip)).toEqual([here.ip]);
    const theirs = list.find((s) => s.ip === phone.ip)!.id;
    expect((await viewer.post("/api/auth/sessions/sign-out", { id: theirs })).json()).toEqual({ signedOut: 0 });
    expect((await here.post("/api/auth/sessions/sign-out", { id: theirs })).json()).toEqual({ signedOut: 1 });
    expect((await phone.get("/api/auth/me")).statusCode).toBe(401);
    expect((await here.post("/api/auth/sessions/sign-out")).json()).toEqual({ signedOut: 1 });
    expect((await third.get("/api/auth/me")).statusCode).toBe(401);
    expect((await here.get("/api/auth/me")).statusCode).toBe(200);
    expect((await viewer.get("/api/auth/me")).statusCode).toBe(200);
  });

  it("emails about a new device and a changed password, but not about the same device again", async () => {
    const T = await createTenant(t.db, "Mail");
    const subjects = () => t.mailer.outbox.filter((m) => m.to === T.adminEmail).map((m) => m.subject);
    await new Agent(t.app).login(T.adminEmail);
    const a = await new Agent(t.app).login(T.adminEmail);
    expect(subjects()).toEqual([]);
    await t.app.inject({ method: "POST", url: "/api/auth/login", payload: { email: T.adminEmail, password: PASSWORD }, headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36" }, remoteAddress: "10.77.0.1" });
    expect((await a.post("/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "Another-Horse-77" })).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(subjects()).toEqual(["Lensmon AI security: new sign-in", "Lensmon AI security: password changed"]);
  });

  it("names devices without version numbers", () => {
    expect(deviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0")).toBe("Edge on Windows");
    expect(deviceName("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36")).toBe("Chrome on Android");
    expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1 Version/18.0 Safari/604.1")).toBe("Safari on iPhone");
    expect(deviceName(null)).toBe("Unknown device");
  });
});
