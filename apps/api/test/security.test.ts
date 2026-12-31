/** Phase 7: two-factor sign-in, company 2FA policy, privacy exports, deletion request, retention and purge. */
import { unzipSync, strFromU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { purgeTenant, runRetention } from "../src/privacy/retention.js";
import { base32Decode, base32Encode, hotp, newRecoveryCodes, totpCode, verifyTotp } from "../src/security/totp.js";
import { SettingsStore } from "../src/lib/settings.js";
import { Agent, createSuperAdmin, createTenant, enableTotp, makeApp, PASSWORD, type TestCtx } from "./helpers.js";

let t: TestCtx;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t.app.close(); await t.db.close(); });

const STEP = 30_000;
const sql = (q: string, p: unknown[] = []) => t.db.tx(SYSTEM_CONTEXT, (c) => c.query(q, p));
const zipJson = (buf: Buffer) => {
  const files = unzipSync(new Uint8Array(buf));
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, k.endsWith(".json") ? JSON.parse(strFromU8(v)) : strFromU8(v)]));
};

describe("TOTP (RFC 6238)", () => {
  it("matches the RFC 6238 SHA-1 test vectors", () => {
    // RFC 6238 appendix B, secret "12345678901234567890", 8 digits truncated to our 6.
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    expect(base32Decode(secret).toString()).toBe("12345678901234567890");
    expect(totpCode(secret, 59_000)).toBe("287082");
    expect(totpCode(secret, 1111111109_000)).toBe("081804");
    expect(totpCode(secret, 1234567890_000)).toBe("005924");
    expect(totpCode(secret, 2000000000_000)).toBe("279037");
    expect(hotp(Buffer.from("12345678901234567890"), 0)).toBe("755224"); // RFC 4226 vector
  });

  it("accepts ±1 step, refuses older ones, and never accepts the same step twice", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    const now = 1_700_000_000_000;
    const step = Math.floor(now / STEP);
    expect(verifyTotp(secret, totpCode(secret, now - STEP), null, now)).toBe(step - 1);
    expect(verifyTotp(secret, totpCode(secret, now + STEP), null, now)).toBe(step + 1);
    expect(verifyTotp(secret, totpCode(secret, now - 2 * STEP), null, now)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, now), step, now)).toBeNull();     // replay
    expect(verifyTotp(secret, totpCode(secret, now), step - 1, now)).toBe(step);
    expect(verifyTotp(secret, "12345", null, now)).toBeNull();
    expect(verifyTotp(secret, "abcdef", null, now)).toBeNull();
  });

  it("recovery codes are random and well formed", () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  });
});

describe("turning on two-factor sign-in", () => {
  it("setup → enable → login needs a code; secrets are stored encrypted; codes cannot be replayed", async () => {
    const T = await createTenant(t.db, "Mfa1");
    const other = await new Agent(t.app).login(T.adminEmail);
    const a = await new Agent(t.app).login(T.adminEmail);

    expect((await a.post("/api/auth/2fa/setup", { password: "wrong-password" })).statusCode).toBe(400);
    const setup = await a.post("/api/auth/2fa/setup", { password: PASSWORD });
    expect(setup.statusCode).toBe(200);
    const { secret, otpauthUri } = setup.json();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(otpauthUri).toContain("otpauth://totp/Lensmon%20AI");
    expect(otpauthUri).toContain(`secret=${secret}`);

    const row = (await sql("SELECT totp_pending_enc, totp_secret_enc, totp_enabled FROM tenant_users WHERE id = $1", [T.adminId])).rows[0];
    expect(row.totp_enabled).toBe(false);
    expect(row.totp_pending_enc.toString("latin1")).not.toContain(secret); // sealed, not plain

    expect((await a.post("/api/auth/2fa/enable", { code: "000000" })).json().error.code).toBe("invalid_2fa_code");
    const en = await a.post("/api/auth/2fa/enable", { code: totpCode(secret) });
    expect(en.statusCode).toBe(200);
    const codes: string[] = en.json().recoveryCodes;
    expect(codes).toHaveLength(10);

    // Other sessions (password only) are signed out; this one continues.
    expect((await other.get("/api/auth/me")).statusCode).toBe(401);
    const me = await a.get("/api/auth/me");
    expect(me.json().security).toEqual({ totpEnabled: true, mfaRequired: false, mfaSetupRequired: false });
    expect(t.mailer.outbox.some((m) => m.to === T.adminEmail && /two-factor sign-in turned on/.test(m.subject))).toBe(true);
    const stored = (await sql("SELECT code_hash FROM mfa_recovery_codes WHERE user_id = $1", [T.adminId])).rows;
    expect(stored).toHaveLength(10);
    expect(stored.every((r) => !r.code_hash.toString("latin1").includes(codes[0]!))).toBe(true);

    // Password alone no longer signs in.
    const fresh = new Agent(t.app);
    const step1 = await fresh.post("/api/auth/login", { email: T.adminEmail, password: PASSWORD });
    expect(step1.statusCode).toBe(200);
    expect(step1.json()).toEqual({ mfaRequired: true, challenge: expect.any(String) });
    expect(step1.headers["set-cookie"]).toBeUndefined();
    expect((await fresh.get("/api/auth/me")).statusCode).toBe(401);

    // The code just used for "enable" is refused (same step), the next step's code works once.
    expect((await fresh.post("/api/auth/login/2fa", { challenge: step1.json().challenge, code: totpCode(secret) })).statusCode).toBe(401);
    const next = totpCode(secret, Date.now() + STEP);
    const ok = await fresh.post("/api/auth/login/2fa", { challenge: step1.json().challenge, code: next });
    expect(ok.statusCode).toBe(200);
    fresh.csrf = ok.json().csrfToken;
    expect((await fresh.get("/api/auth/me")).statusCode).toBe(200);

    // The same challenge cannot be used again, and the same code cannot be used on a new challenge.
    expect((await new Agent(t.app).post("/api/auth/login/2fa", { challenge: step1.json().challenge, code: next })).json().error.code).toBe("mfa_challenge_expired");
    const again = await new Agent(t.app).post("/api/auth/login", { email: T.adminEmail, password: PASSWORD });
    expect((await new Agent(t.app).post("/api/auth/login/2fa", { challenge: again.json().challenge, code: next })).statusCode).toBe(401);

    // Recovery code: works once.
    const r1 = await new Agent(t.app).post("/api/auth/login", { email: T.adminEmail, password: PASSWORD });
    expect((await new Agent(t.app).post("/api/auth/login/2fa", { challenge: r1.json().challenge, recoveryCode: codes[0]!.toLowerCase() })).statusCode).toBe(200);
    const r2 = await new Agent(t.app).post("/api/auth/login", { email: T.adminEmail, password: PASSWORD });
    expect((await new Agent(t.app).post("/api/auth/login/2fa", { challenge: r2.json().challenge, recoveryCode: codes[0] })).statusCode).toBe(401);
    expect(t.mailer.outbox.some((m) => m.to === T.adminEmail && /recovery code was used/.test(m.subject))).toBe(true);

    const audits = (await sql("SELECT action FROM audit_logs WHERE actor_user_id = $1", [T.adminId])).rows.map((r) => r.action);
    expect(audits).toEqual(expect.arrayContaining(["auth.2fa_setup_started", "auth.2fa_enabled", "auth.2fa_failed", "auth.login"]));
  });

  it("a challenge allows 5 wrong codes, then expires; wrong codes count toward the account lock", async () => {
    const T = await createTenant(t.db, "Mfa2");
    await enableTotp(t.db, T.adminEmail);
    const agent = new Agent(t.app);
    const { challenge } = (await agent.post("/api/auth/login", { email: T.adminEmail, password: PASSWORD })).json();
    for (let i = 0; i < 4; i++) expect((await agent.post("/api/auth/login/2fa", { challenge, code: "000000" })).statusCode).toBe(401);
    // 5th wrong code locks the account (max_failed_logins = 5).
    expect((await agent.post("/api/auth/login/2fa", { challenge, code: "000000" })).statusCode).toBe(401);
    expect((await agent.post("/api/auth/login/2fa", { challenge, code: "000000" })).json().error.code).toBe("mfa_challenge_expired");
    expect((await new Agent(t.app).post("/api/auth/login", { email: T.adminEmail, password: PASSWORD })).json().error.code).toBe("invalid_credentials");
  });

  it("an expired challenge, or one for a user disabled meanwhile, does not sign in", async () => {
    const T = await createTenant(t.db, "Mfa3");
    const secret = await enableTotp(t.db, T.adminEmail);
    const agent = new Agent(t.app);
    const c1 = (await agent.post("/api/auth/login", { email: T.adminEmail, password: PASSWORD })).json().challenge;
    await sql("UPDATE mfa_challenges SET expires_at = now() - interval '1 second' WHERE user_id = $1", [T.adminId]);
    expect((await agent.post("/api/auth/login/2fa", { challenge: c1, code: totpCode(secret) })).json().error.code).toBe("mfa_challenge_expired");

    const c2 = (await agent.post("/api/auth/login", { email: T.adminEmail, password: PASSWORD })).json().challenge;
    await sql("UPDATE tenant_users SET status = 'disabled', is_owner = false WHERE id = $1", [T.adminId]);
    expect((await agent.post("/api/auth/login/2fa", { challenge: c2, code: totpCode(secret) })).statusCode).toBe(401);
  });

  it("turning it off needs password and a current code; new recovery codes replace the old ones", async () => {
    const T = await createTenant(t.db, "Mfa4");
    const secret = await enableTotp(t.db, T.viewerEmail);
    const v = await new Agent(t.app).login(T.viewerEmail);
    await sql("UPDATE tenant_users SET totp_last_step = NULL WHERE id = $1", [T.viewerId]);

    const regen = await v.post("/api/auth/2fa/recovery-codes", { password: PASSWORD, code: totpCode(secret) });
    expect(regen.statusCode).toBe(200);
    const codes: string[] = regen.json().recoveryCodes;
    expect((await v.get("/api/auth/2fa")).json()).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });

    expect((await v.post("/api/auth/2fa/disable", { password: "nope-nope-nope", code: codes[0] })).statusCode).toBe(400);
    expect((await v.post("/api/auth/2fa/disable", { password: PASSWORD, code: "123456" })).statusCode).toBe(400);
    expect((await v.post("/api/auth/2fa/disable", { password: PASSWORD, code: codes[1] })).statusCode).toBe(200);
    const row = (await sql("SELECT totp_enabled, totp_secret_enc FROM tenant_users WHERE id = $1", [T.viewerId])).rows[0];
    expect(row).toEqual({ totp_enabled: false, totp_secret_enc: null });
    expect((await sql("SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = $1", [T.viewerId])).rows[0].n).toBe(0);
    expect((await new Agent(t.app).post("/api/auth/login", { email: T.viewerEmail, password: PASSWORD })).json().csrfToken).toBeTypeOf("string");
  });

  it("the database refuses 'enabled' without a secret", async () => {
    const T = await createTenant(t.db, "Mfa5");
    await expect(sql("UPDATE tenant_users SET totp_enabled = true WHERE id = $1", [T.adminId])).rejects.toThrow(/totp_enabled_has_secret/);
  });
});

describe("two-factor policy", () => {
  it("Super Admins without 2FA get a setup-only session until they turn it on", async () => {
    const email = await createSuperAdmin(t.db, undefined, { totp: false });
    const o = await new Agent(t.app).login(email);
    const me = await o.get("/api/auth/me");
    expect(me.json().security).toEqual({ totpEnabled: false, mfaRequired: true, mfaSetupRequired: true });
    const blocked = await o.get("/api/platform/overview");
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("mfa_setup_required");
    expect((await o.get("/api/auth/my-data")).statusCode).toBe(403);

    const { secret } = (await o.post("/api/auth/2fa/setup", { password: PASSWORD })).json();
    expect((await o.post("/api/auth/2fa/enable", { code: totpCode(secret) })).statusCode).toBe(200);
    expect((await o.get("/api/platform/overview")).statusCode).toBe(200);
    // Required: cannot be turned off.
    const off = await o.post("/api/auth/2fa/disable", { password: PASSWORD, code: totpCode(secret, Date.now() + STEP) });
    expect(off.json().error.code).toBe("mfa_required");
  });

  it("a company can require 2FA for all its users; the admin must have it first", async () => {
    const T = await createTenant(t.db, "Policy");
    const admin = await new Agent(t.app).login(T.adminEmail);
    expect((await admin.put("/api/tenant/security", { require2fa: true })).json().error.code).toBe("mfa_not_enabled");
    const viewer = await new Agent(t.app).login(T.viewerEmail);
    expect((await viewer.put("/api/tenant/security", { require2fa: true })).statusCode).toBe(403);

    await enableTotp(t.db, T.adminEmail);
    const admin2 = await new Agent(t.app).login(T.adminEmail);
    const on = await admin2.put("/api/tenant/security", { require2fa: true });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toEqual({ require2fa: true, usersWithout2fa: 1 });

    // The viewer's existing session is now limited to 2FA setup.
    expect((await viewer.get("/api/tenant/overview")).json().error.code).toBe("mfa_setup_required");
    expect((await viewer.get("/api/auth/me")).json().security.mfaSetupRequired).toBe(true);
    expect((await viewer.post("/api/tenant/branches", { name: "X" })).statusCode).toBe(403);

    // The tenant cannot lift the platform lifecycle guard through this flag.
    await expect(t.db.tx({ tenantId: T.id, userId: T.adminId, isPlatformAdmin: false },
      (c) => c.query("UPDATE tenants SET purged_at = now() WHERE id = $1", [T.id]))).rejects.toThrow(/lifecycle/);
  });

  it("admins can reset a user's 2FA in their own company only; Super Admins for any client", async () => {
    const A = await createTenant(t.db, "ResetA");
    const B = await createTenant(t.db, "ResetB");
    await enableTotp(t.db, A.viewerEmail);
    await enableTotp(t.db, B.viewerEmail);
    const viewerSession = await new Agent(t.app).login(A.viewerEmail);
    const adminA = await new Agent(t.app).login(A.adminEmail);

    expect((await adminA.post(`/api/tenant/users/${B.viewerId}/2fa/reset`)).statusCode).toBe(404);
    expect((await adminA.post(`/api/tenant/users/${A.adminId}/2fa/reset`)).json().error.code).toBe("self_change");
    const viewer = await new Agent(t.app).login(A.viewerEmail);
    expect((await viewer.post(`/api/tenant/users/${A.adminId}/2fa/reset`)).statusCode).toBe(403);

    const users = (await adminA.get("/api/tenant/users")).json().users;
    expect(users.find((u: { id: string }) => u.id === A.viewerId).totp_enabled).toBe(true);
    expect((await adminA.post(`/api/tenant/users/${A.viewerId}/2fa/reset`)).statusCode).toBe(200);
    expect((await viewerSession.get("/api/auth/me")).statusCode).toBe(401); // signed out everywhere
    expect((await sql("SELECT totp_enabled FROM tenant_users WHERE id = $1", [A.viewerId])).rows[0].totp_enabled).toBe(false);
    expect((await sql("SELECT totp_enabled FROM tenant_users WHERE id = $1", [B.viewerId])).rows[0].totp_enabled).toBe(true);

    const owner = await new Agent(t.app).login(await createSuperAdmin(t.db));
    expect((await owner.post(`/api/platform/tenants/${A.id}/users/${B.viewerId}/2fa/reset`)).statusCode).toBe(404);
    expect((await owner.post(`/api/platform/tenants/${B.id}/users/${B.viewerId}/2fa/reset`)).statusCode).toBe(200);
    expect((await sql("SELECT action FROM audit_logs WHERE target_id = $1", [B.viewerId])).rows.map((r) => r.action)).toContain("platform.user_2fa_reset");
  });

  it("no route returns 2FA secrets, pending secrets or recovery code hashes", async () => {
    const T = await createTenant(t.db, "NoLeak");
    await enableTotp(t.db, T.adminEmail);
    const a = await new Agent(t.app).login(T.adminEmail);
    const bodies = await Promise.all(["/api/auth/me", "/api/auth/2fa", "/api/tenant/users", "/api/tenant/profile"].map((u) => a.get(u)));
    for (const b of bodies) expect(b.body).not.toMatch(/totp_secret|totp_pending|code_hash|password_hash/);
  });
});

describe("privacy: exports and deletion request", () => {
  it("company export contains the company's data and no secrets; viewers cannot export", async () => {
    const A = await createTenant(t.db, "ExpA");
    const B = await createTenant(t.db, "ExpB");
    await enableTotp(t.db, A.viewerEmail);
    await sql(`INSERT INTO cameras (tenant_id, branch_id, name, protocol) VALUES ($1, $2, 'Export Cam', 'rtsp'), ($3, $4, 'Other Co Cam', 'rtsp')`,
      [A.id, A.branchId, B.id, B.branchId]);
    const admin = await new Agent(t.app).login(A.adminEmail);
    const res = await admin.get("/api/tenant/privacy/export");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/zip");
    expect(res.headers["cache-control"]).toBe("no-store");
    const files = zipJson(res.rawPayload);
    expect(files["README.txt"]).toContain("Not included, by design");
    expect(files["company.json"][0].id).toBe(A.id);
    expect(files["cameras.json"].map((c: { name: string }) => c.name)).toEqual(["Export Cam"]);
    expect(files["users.json"]).toHaveLength(2);
    const all = JSON.stringify(files);
    expect(all).not.toContain(B.id);
    expect(all).not.toContain("Other Co Cam");
    expect(all).not.toMatch(/password_hash|totp_secret|token_hash|code_hash|argon2/);
    expect((await sql("SELECT action FROM audit_logs WHERE tenant_id = $1 AND action = 'privacy.company_exported'", [A.id])).rowCount).toBe(1);

    const viewer = await new Agent(t.app).login(A.viewerEmail);
    expect((await viewer.get("/api/tenant/privacy/export")).statusCode).toBe(403);
  });

  it("anyone can download their own data, and only their own", async () => {
    const A = await createTenant(t.db, "MyData");
    const v = await new Agent(t.app).login(A.viewerEmail);
    const res = await v.get("/api/auth/my-data");
    expect(res.statusCode).toBe(200);
    const files = zipJson(res.rawPayload);
    expect(files["account.json"]).toHaveLength(1);
    expect(files["account.json"][0].email).toBe(A.viewerEmail);
    expect(files["sessions.json"].length).toBeGreaterThan(0);
    expect(JSON.stringify(files)).not.toContain(A.adminEmail);
    expect(JSON.stringify(files)).not.toMatch(/password_hash|token_hash/);
    expect((await new Agent(t.app).get("/api/auth/my-data")).statusCode).toBe(401);
  });

  it("a deletion request opens one urgent ticket for Lensmon AI and is audited", async () => {
    const A = await createTenant(t.db, "DelReq");
    await createSuperAdmin(t.db);
    const admin = await new Agent(t.app).login(A.adminEmail);
    expect((await admin.post("/api/tenant/privacy/deletion-request", { confirmName: "wrong" })).json().error.code).toBe("confirmation_mismatch");
    const r = await admin.post("/api/tenant/privacy/deletion-request", { confirmName: "delreq co", reason: "Closing the business" });
    expect(r.statusCode).toBe(201);
    expect((await admin.post("/api/tenant/privacy/deletion-request", { confirmName: "DelReq Co" })).statusCode).toBe(409);
    const ticket = (await sql("SELECT category, priority, subject FROM support_tickets WHERE id = $1", [r.json().ticket.id])).rows[0];
    expect(ticket).toEqual({ category: "account", priority: "urgent", subject: "Delete company account: DelReq Co" });
    expect((await sql("SELECT 1 FROM notifications WHERE tenant_id = $1 AND template = 'support' AND subject LIKE '%deletion request%'", [A.id])).rowCount).toBeGreaterThan(0);
    const summary = (await admin.get("/api/tenant/privacy")).json();
    expect(summary.deletionRequest.ticket_no).toBeTypeOf("number");
    expect(summary.retention.auditLogDays).toBe(730);
    const viewer = await new Agent(t.app).login(A.viewerEmail);
    expect((await viewer.post("/api/tenant/privacy/deletion-request", { confirmName: "DelReq Co" })).statusCode).toBe(403);
  });
});

describe("privacy: retention and purge", () => {
  it("purges a deleted company after its restore window, keeping tax records", async () => {
    const A = await createTenant(t.db, "Purge");
    const keep = await createTenant(t.db, "Keep");
    const cam = (await sql("INSERT INTO cameras (tenant_id, branch_id, name, protocol) VALUES ($1, $2, 'Purge Cam', 'rtsp') RETURNING id", [A.id, A.branchId])).rows[0].id;
    await sql("INSERT INTO cameras (tenant_id, branch_id, name, protocol) VALUES ($1, $2, 'Keep Cam', 'rtsp')", [keep.id, keep.branchId]);
    await sql("INSERT INTO alerts (tenant_id, camera_id, branch_id, detection_type, priority, title, first_seen_at, last_seen_at, dedup_key) VALUES ($1, $2, $3, 'person', 'high', 'x', now(), now(), 'purge-test')", [A.id, cam, A.branchId]);
    await sql("UPDATE tenants SET deleted_at = now() - interval '40 days', purge_after = now() - interval '10 days', contact_email = 'boss@purge.test' WHERE id = $1", [A.id]);

    const s = await new SettingsStore(t.db).get();
    const r = await runRetention(t.db, s);
    expect(r.tenantsPurged).toBeGreaterThanOrEqual(1);

    const count = async (table: string, id: string) => (await sql(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [id])).rows[0].n;
    for (const table of ["cameras", "alerts", "branches", "user_sessions"]) expect(await count(table, A.id)).toBe(0);
    expect(await count("subscriptions", A.id)).toBe(1);           // tax record kept
    expect(await count("cameras", keep.id)).toBe(1);              // other company untouched
    const tenant = (await sql("SELECT purged_at, contact_email, name FROM tenants WHERE id = $1", [A.id])).rows[0];
    expect(tenant.purged_at).not.toBeNull();
    expect(tenant.contact_email).toBeNull();
    const users = (await sql("SELECT email, full_name, password_hash, anonymised_at FROM tenant_users WHERE tenant_id = $1", [A.id])).rows;
    expect(users.every((u) => /@anonymised\.invalid$/.test(u.email) && u.full_name === "Deleted user" && !u.password_hash && u.anonymised_at)).toBe(true);
    expect((await sql("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'privacy.tenant_purged'", [A.id])).rowCount).toBe(1);

    // A deleted company still inside its restore window is not purged.
    const B = await createTenant(t.db, "Restorable");
    await sql("UPDATE tenants SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1", [B.id]);
    await runRetention(t.db, s);
    expect(await count("branches", B.id)).toBe(1);
  });

  it("anonymises removed users after the waiting period and prunes old records", async () => {
    const A = await createTenant(t.db, "Anon");
    await sql("UPDATE tenant_users SET deleted_at = now() - interval '31 days', status = 'disabled' WHERE id = $1", [A.viewerId]);
    await sql("INSERT INTO notifications (tenant_id, channel, template, status, created_at) VALUES ($1, 'in_app', 'x', 'sent', now() - interval '200 days'), ($1, 'in_app', 'y', 'sent', now())", [A.id]);
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("INSERT INTO login_attempts (email, success, created_at) VALUES ('old@anon.test', false, now() - interval '100 days')"));
    const r = await runRetention(t.db, await new SettingsStore(t.db).get());
    expect(r.usersAnonymised).toBeGreaterThanOrEqual(1);
    const v = (await sql("SELECT email, full_name, phone FROM tenant_users WHERE id = $1", [A.viewerId])).rows[0];
    expect(v.email).toBe(`deleted-${A.viewerId}@anonymised.invalid`);
    expect(v.full_name).toBe("Deleted user");
    expect((await sql("SELECT template FROM notifications WHERE tenant_id = $1", [A.id])).rows.map((x) => x.template)).toEqual(["y"]);
    expect((await sql("SELECT 1 FROM login_attempts WHERE email = 'old@anon.test'")).rowCount).toBe(0);
  });

  it("audit logs and login attempts cannot be pruned below their floors, or deleted directly", async () => {
    await expect(sql("SELECT prune_audit_logs(30)")).rejects.toThrow(/at least 365/);
    await expect(sql("SELECT prune_login_attempts(1)")).rejects.toThrow(/at least 30/);
    await expect(sql("DELETE FROM audit_logs")).rejects.toThrow(/permission denied/);
    const owner = await new Agent(t.app).login(await createSuperAdmin(t.db));
    expect((await owner.put("/api/platform/settings/audit.retention_days", { value: 100 })).statusCode).toBe(400);
  });

  it("purgeTenant leaves no rows in any operational table", async () => {
    const A = await createTenant(t.db, "PurgeAll");
    await t.db.tx(SYSTEM_CONTEXT, (c) => purgeTenant(c, A.id));
    const tables = (await sql(`SELECT table_name FROM information_schema.columns WHERE column_name = 'tenant_id' AND table_schema = 'public'
      AND table_name IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public')`)).rows.map((r) => r.table_name as string);
    const kept = new Set(["subscriptions", "billing_orders", "invoices", "payments", "coupon_redemptions", "billing_reminders", "audit_logs", "tenant_users"]);
    for (const table of tables.filter((x) => !kept.has(x))) {
      expect([table, (await sql(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [A.id])).rows[0].n]).toEqual([table, 0]);
    }
  });
});
