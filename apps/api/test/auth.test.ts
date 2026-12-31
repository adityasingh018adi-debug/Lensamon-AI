import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { Agent, createSuperAdmin, createTenant, linkToken, makeApp, PASSWORD, type TestCtx } from "./helpers.js";

let t: TestCtx;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("login / logout", () => {
  it("logs in with valid credentials and sets an HttpOnly, SameSite session cookie", async () => {
    const tenant = await createTenant(t.db, "LoginOk");
    const agent = new Agent(t.app);
    const res = await agent.post("/api/auth/login", { email: tenant.adminEmail, password: PASSWORD });
    expect(res.statusCode).toBe(200);
    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(res.json().csrfToken).toBeTypeOf("string");
    agent.csrf = res.json().csrfToken;
    const me = await agent.get("/api/auth/me");
    expect(me.statusCode).toBe(200);
    expect(me.json().user.role).toBe("client_admin");
    expect(me.json().tenant.id).toBe(tenant.id);
    expect(me.json().subscription.plan_code).toBe("starter");
  });

  it("returns the same generic error for a wrong password and an unknown email", async () => {
    const tenant = await createTenant(t.db, "Generic");
    const a = await new Agent(t.app).post("/api/auth/login", { email: tenant.adminEmail, password: "Wrong-password-1" });
    const b = await new Agent(t.app).post("/api/auth/login", { email: "nobody@nowhere.test", password: "Wrong-password-1" });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().error.message).toBe(b.json().error.message);
  });

  it("locks the account after 5 failed attempts, even for the right password", async () => {
    const tenant = await createTenant(t.db, "Lockout");
    const agent = new Agent(t.app);
    for (let i = 0; i < 5; i++) {
      expect((await agent.post("/api/auth/login", { email: tenant.adminEmail, password: "Wrong-password-1" })).statusCode).toBe(401);
    }
    const res = await agent.post("/api/auth/login", { email: tenant.adminEmail, password: PASSWORD });
    expect(res.statusCode).toBe(401);
    // A locked account must look the same as an unknown email, or a stranger could find out who has an account.
    const unknown = await agent.post("/api/auth/login", { email: "nobody2@nowhere.test", password: PASSWORD });
    expect(res.json()).toEqual(unknown.json());
  });

  it("rate-limits login attempts per IP", async () => {
    const agent = new Agent(t.app);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await agent.post("/api/auth/login", { email: `x${i}@rl.test`, password: "x" })).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it("logout revokes the session server-side (a copied cookie stops working)", async () => {
    const tenant = await createTenant(t.db, "Logout");
    const agent = await new Agent(t.app).login(tenant.adminEmail);
    const stolen = agent.cookie;
    expect((await agent.post("/api/auth/logout")).statusCode).toBe(200);
    const thief = new Agent(t.app);
    thief.cookie = stolen;
    expect((await thief.get("/api/auth/me")).statusCode).toBe(401);
  });

  it("expires idle sessions", async () => {
    const tenant = await createTenant(t.db, "Idle");
    const agent = await new Agent(t.app).login(tenant.adminEmail);
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE user_sessions SET last_seen_at = now() - interval '2 hours' WHERE user_id = $1", [tenant.adminId]));
    expect((await agent.get("/api/auth/me")).statusCode).toBe(401);
  });

  it("rejects disabled users even with a valid session", async () => {
    const tenant = await createTenant(t.db, "Disabled");
    const agent = await new Agent(t.app).login(tenant.viewerEmail);
    await t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE tenant_users SET status = 'disabled' WHERE id = $1", [tenant.viewerId]));
    expect((await agent.get("/api/auth/me")).statusCode).toBe(401);
  });
});

describe("CSRF and origin protection", () => {
  it("rejects state-changing requests without the CSRF token", async () => {
    const tenant = await createTenant(t.db, "Csrf");
    const agent = await new Agent(t.app).login(tenant.adminEmail);
    const res = await agent.post("/api/tenant/branches", { name: "No token" }, { csrf: false });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("csrf_failed");
  });

  it("rejects cross-origin state-changing requests", async () => {
    const tenant = await createTenant(t.db, "Origin");
    const agent = await new Agent(t.app).login(tenant.adminEmail);
    const res = await agent.post("/api/tenant/branches", { name: "Evil" }, { origin: "https://evil.example" });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("bad_origin");
  });
});

describe("password recovery", () => {
  it("emails a one-time reset link, revokes old sessions, and rejects reuse", async () => {
    const tenant = await createTenant(t.db, "Reset");
    const oldSession = await new Agent(t.app).login(tenant.adminEmail);

    const req = await new Agent(t.app).post("/api/auth/forgot-password", { email: tenant.adminEmail });
    expect(req.statusCode).toBe(202);
    const mail = t.mailer.outbox.at(-1)!;
    expect(mail.to).toBe(tenant.adminEmail);
    const token = linkToken(mail.text);

    const weak = await new Agent(t.app).post("/api/auth/reset-password", { token, password: "short" });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error.code).toBe("weak_password");

    const ok = await new Agent(t.app).post("/api/auth/reset-password", { token, password: "Brand-New-Pass-7" });
    expect(ok.statusCode).toBe(200);
    expect((await oldSession.get("/api/auth/me")).statusCode).toBe(401);

    const reuse = await new Agent(t.app).post("/api/auth/reset-password", { token, password: "Another-Pass-8x" });
    expect(reuse.statusCode).toBe(400);
    await new Agent(t.app).login(tenant.adminEmail, "Brand-New-Pass-7");
  });

  it("responds identically for unknown emails (no account enumeration) and sends nothing", async () => {
    const before = t.mailer.outbox.length;
    const res = await new Agent(t.app).post("/api/auth/forgot-password", { email: "ghost@nowhere.test" });
    expect(res.statusCode).toBe(202);
    expect(t.mailer.outbox.length).toBe(before);
  });

  it("change-password requires the current password and signs out other sessions", async () => {
    const tenant = await createTenant(t.db, "Change");
    const other = await new Agent(t.app).login(tenant.adminEmail);
    const agent = await new Agent(t.app).login(tenant.adminEmail);
    expect((await agent.post("/api/auth/change-password", { currentPassword: "nope", newPassword: "Changed-Pass-99" })).statusCode).toBe(400);
    expect((await agent.post("/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "Changed-Pass-99" })).statusCode).toBe(200);
    expect((await agent.get("/api/auth/me")).statusCode).toBe(200);
    expect((await other.get("/api/auth/me")).statusCode).toBe(401);
  });
});

describe("invitation flow", () => {
  it("Super Admin creates a client; the invited admin sets a password and logs in", async () => {
    const owner = await new Agent(t.app).login(await createSuperAdmin(t.db));
    const res = await owner.post("/api/platform/tenants", {
      name: "Invite Flow Pvt Ltd",
      admin: { fullName: "Asha Rao", email: "asha@inviteflow.test" },
      subscription: { planCode: "growth", billingCycle: "monthly", mode: "trial" },
    });
    expect(res.statusCode).toBe(201);
    const { invitation } = res.json();
    expect(invitation.emailed).toBe(false); // console mailer: link is returned to the admin
    const token = linkToken(invitation.link);

    // Not active before accepting.
    expect((await new Agent(t.app).post("/api/auth/login", { email: "asha@inviteflow.test", password: "Strong-Pass-2026x" })).statusCode).toBe(401);
    // A reset token cannot be used as an invite and vice versa.
    expect((await new Agent(t.app).post("/api/auth/reset-password", { token, password: "Strong-Pass-2026x" })).statusCode).toBe(400);
    expect((await new Agent(t.app).post("/api/auth/accept-invite", { token, password: "Strong-Pass-2026x" })).statusCode).toBe(200);
    const agent = await new Agent(t.app).login("asha@inviteflow.test", "Strong-Pass-2026x");
    const me = (await agent.get("/api/auth/me")).json();
    expect(me.subscription.status).toBe("trialing");
  });
});
