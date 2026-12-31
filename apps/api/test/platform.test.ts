import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { Agent, createSuperAdmin, createTenant, PASSWORD, makeApp, type TestCtx } from "./helpers.js";

let t: TestCtx;
let owner: Agent;
beforeAll(async () => {
  t = await makeApp();
  owner = await new Agent(t.app).login(await createSuperAdmin(t.db));
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

const newClient = (overrides: Record<string, unknown> = {}) => ({
  name: `Client ${Math.random().toString(36).slice(2, 8)}`,
  admin: { fullName: "Admin Person", email: `admin-${Math.random().toString(36).slice(2, 8)}@client.test` },
  subscription: { planCode: "professional", billingCycle: "monthly", mode: "active" },
  ...overrides,
});

describe("client lifecycle", () => {
  it("creates a client with a paid plan priced from the catalogue", async () => {
    const res = await owner.post("/api/platform/tenants", newClient());
    expect(res.statusCode).toBe(201);
    const detail = (await owner.get(`/api/platform/tenants/${res.json().tenant.id}`)).json();
    expect(detail.subscription.effective_status).toBe("active");
    expect(detail.subscription.price_paise).toBe(299900);
    expect(detail.subscription.total_camera_limit).toBe(16);
    expect(detail.users).toHaveLength(1);
    expect(detail.users[0].status).toBe("invited");
  });

  it("starts a trial with zero price and the plan's trial length", async () => {
    const res = await owner.post("/api/platform/tenants", newClient({ subscription: { planCode: "starter", billingCycle: "monthly", mode: "trial" } }));
    const s = (await owner.get(`/api/platform/tenants/${res.json().tenant.id}`)).json().subscription;
    expect(s.status).toBe("trialing");
    expect(s.price_paise).toBe(0);
    const days = (new Date(s.current_period_end).getTime() - new Date(s.current_period_start).getTime()) / 86_400_000;
    expect(Math.round(days)).toBe(14);
  });

  it("refuses a cycle with no configured price, and a custom plan without a camera limit", async () => {
    const q = await owner.post("/api/platform/tenants", newClient({ subscription: { planCode: "starter", billingCycle: "quarterly", mode: "active" } }));
    expect(q.statusCode).toBe(400);
    expect(q.json().error.code).toBe("price_required");
    const e = await owner.post("/api/platform/tenants", newClient({ subscription: { planCode: "enterprise", billingCycle: "yearly", mode: "active", pricePaise: 50000000 } }));
    expect(e.json().error.code).toBe("camera_limit_required");
    const ok = await owner.post("/api/platform/tenants", newClient({ subscription: { planCode: "enterprise", billingCycle: "yearly", mode: "active", pricePaise: 50000000, cameraLimit: 120 } }));
    expect(ok.statusCode).toBe(201);
  });

  it("refuses a duplicate admin email and rolls the whole client back", async () => {
    const body = newClient();
    expect((await owner.post("/api/platform/tenants", body)).statusCode).toBe(201);
    const again = await owner.post("/api/platform/tenants", { ...body, name: "Other name" });
    expect(again.statusCode).toBe(409);
    const list = (await owner.get(`/api/platform/tenants?search=${encodeURIComponent("Other name")}`)).json();
    expect(list.total).toBe(0);
  });

  it("extends a subscription and changes the camera limit", async () => {
    const c = await createTenant(t.db, "Extend");
    const before = (await owner.get(`/api/platform/tenants/${c.id}`)).json().subscription;
    const res = await owner.patch(`/api/platform/tenants/${c.id}/subscription`, { extendDays: 30, cameraLimit: 6, extraCameras: 2 });
    expect(res.statusCode).toBe(200);
    const after = (await owner.get(`/api/platform/tenants/${c.id}`)).json().subscription;
    expect(new Date(after.current_period_end).getTime() - new Date(before.current_period_end).getTime()).toBe(30 * 86_400_000);
    expect(after.total_camera_limit).toBe(8);
  });

  it("suspending a client ends its sessions and blocks login; activating restores access", async () => {
    const c = await createTenant(t.db, "Suspend");
    const client = await new Agent(t.app).login(c.adminEmail);
    expect((await owner.post(`/api/platform/tenants/${c.id}/suspend`, { reason: "Unpaid invoice" })).statusCode).toBe(200);
    expect((await client.get("/api/auth/me")).statusCode).toBe(401);
    const blocked = await new Agent(t.app).post("/api/auth/login", { email: c.adminEmail, password: "Correct-Horse-42" });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("account_suspended");
    expect((await owner.post(`/api/platform/tenants/${c.id}/activate`)).statusCode).toBe(200);
    await new Agent(t.app).login(c.adminEmail);
  });

  it("delete requires typing the client ID, is soft, and can be restored", async () => {
    const c = await createTenant(t.db, "Delete");
    const wrong = await owner.post(`/api/platform/tenants/${c.id}/delete`, { confirmSlug: "nope" });
    expect(wrong.json().error.code).toBe("confirmation_mismatch");
    expect((await owner.post(`/api/platform/tenants/${c.id}/delete`, { confirmSlug: c.slug })).statusCode).toBe(200);
    expect((await new Agent(t.app).post("/api/auth/login", { email: c.adminEmail, password: "Correct-Horse-42" })).statusCode).toBe(401);
    const deleted = (await owner.get("/api/platform/tenants?status=deleted")).json().tenants;
    expect(deleted.some((x: { id: string }) => x.id === c.id)).toBe(true);
    const restored = await owner.post(`/api/platform/tenants/${c.id}/restore`);
    expect(restored.json().status).toBe("suspended"); // restored clients are reviewed before activation
  });
});

describe("plans, settings and overview", () => {
  it("edits plan prices; the public pricing endpoint reflects it", async () => {
    const plans = (await owner.get("/api/platform/plans")).json().plans;
    const business = plans.find((p: { code: string }) => p.code === "business");
    expect((await owner.patch(`/api/platform/plans/${business.id}`, { priceQuarterlyPaise: 499900 })).statusCode).toBe(200);
    const pub = (await new Agent(t.app).get("/api/public/plans")).json().plans;
    expect(pub.find((p: { code: string }) => p.code === "business").price_quarterly_paise).toBe(499900);
  });

  it("refuses retention and grouping values that would delete evidence or break grouping", async () => {
    for (const [key, value] of [["ai.event_retention_days", 0], ["evidence.default_snapshot_retention_days", 0], ["alerts.grouping_window_minutes", 2000]] as const) {
      const r = await owner.put(`/api/platform/settings/${key}`, { value });
      expect(r.statusCode).toBe(400);
      expect(r.json().error.code).toBe("out_of_range");
    }
    expect((await owner.put("/api/platform/settings/alerts.grouping_window_minutes", { value: 30 })).statusCode).toBe(200);
  });

  it("updates a platform setting", async () => {
    expect((await owner.put("/api/platform/settings/billing.grace_period_days", { value: 10 })).statusCode).toBe(200);
    const s = (await owner.get("/api/platform/settings")).json().settings;
    expect(s.find((x: { key: string }) => x.key === "billing.grace_period_days").value).toBe(10);
  });

  it("overview reports real counts, with MRR from active subscriptions only", async () => {
    // Other test files add cameras to the shared test database in parallel, so compare with real counts taken around the call.
    const countCams = () => t.db.tx(SYSTEM_CONTEXT, (c) => c.query(`SELECT count(*)::int AS n FROM cameras c JOIN tenants t ON t.id = c.tenant_id
      WHERE c.deleted_at IS NULL AND t.deleted_at IS NULL`)).then((r) => r.rows[0].n as number);
    const before = await countCams();
    const o = (await owner.get("/api/platform/overview")).json();
    const after = await countCams();
    expect(o.clients.total).toBeGreaterThan(0);
    expect(o.subscriptions.mrr_paise).toBeGreaterThan(0);
    expect(o.subscriptions.arr_paise).toBe(o.subscriptions.mrr_paise * 12);
    expect(o.cameras.total).toBeGreaterThanOrEqual(Math.min(before, after));
    expect(o.cameras.total).toBeLessThanOrEqual(Math.max(before, after));
    expect(typeof o.aiEvents.last_30d).toBe("number");
    expect(o.aiEvents.last_30d).toBeGreaterThanOrEqual(0);
  });

  it("records the actions in the audit log", async () => {
    const logs = (await owner.get("/api/platform/audit-logs?limit=200")).json().logs.map((l: { action: string }) => l.action);
    for (const a of ["platform.tenant_created", "platform.tenant_suspended", "platform.tenant_deleted", "platform.plan_updated", "auth.login"]) {
      expect(logs).toContain(a);
    }
  });
});

describe("client admin user management", () => {
  it("keeps at least one active Client Admin and blocks self-demotion", async () => {
    const c = await createTenant(t.db, "LastAdmin");
    const admin = await new Agent(t.app).login(c.adminEmail);
    expect((await admin.patch(`/api/tenant/users/${c.adminId}`, { role: "client_viewer" })).json().error.code).toBe("self_change");
    // Promote the viewer, then the original admin can be demoted once they are no longer the owner.
    expect((await admin.patch(`/api/tenant/users/${c.viewerId}`, { role: "client_admin" })).statusCode).toBe(200);
    const second = await new Agent(t.app).login(c.viewerEmail);
    // The owner is protected until they hand the account over.
    expect((await second.patch(`/api/tenant/users/${c.adminId}`, { role: "client_viewer" })).json().error.code).toBe("is_owner");
    expect((await admin.post(`/api/tenant/users/${c.viewerId}/make-owner`, { password: PASSWORD })).statusCode).toBe(200);
    expect((await second.patch(`/api/tenant/users/${c.adminId}`, { role: "client_viewer" })).statusCode).toBe(200);
    // Now `second` is the only admin: it cannot be removed by itself.
    expect((await second.del(`/api/tenant/users/${c.viewerId}`)).json().error.code).toBe("self_change");
  });

  it("invites a viewer who can then accept and log in", async () => {
    const c = await createTenant(t.db, "InviteViewer");
    const admin = await new Agent(t.app).login(c.adminEmail);
    const res = await admin.post("/api/tenant/users", { fullName: "Guard Desk", email: `guard@${c.slug}.test`, role: "client_viewer" });
    expect(res.statusCode).toBe(201);
    const token = decodeURIComponent(/token=([^&]+)/.exec(res.json().invitation.link)![1]!);
    expect((await new Agent(t.app).post("/api/auth/accept-invite", { token, password: "Night-Shift-2026" })).statusCode).toBe(200);
    const viewer = await new Agent(t.app).login(`guard@${c.slug}.test`, "Night-Shift-2026");
    expect((await viewer.get("/api/auth/me")).json().user.role).toBe("client_viewer");
  });
});

describe("public endpoints", () => {
  it("accepts a demo request, visible only to the Super Admin", async () => {
    const res = await new Agent(t.app).post("/api/public/demo-requests", { fullName: "Lead", company: "Prospect Ltd", email: "lead@prospect.test", cameraCount: 12 });
    expect(res.statusCode).toBe(201);
    const list = (await owner.get("/api/platform/demo-requests")).json().requests;
    expect(list.some((r: { company: string }) => r.company === "Prospect Ltd")).toBe(true);
  });

  it("health reports real dependency status", async () => {
    const h = (await new Agent(t.app).get("/api/health")).json();
    expect(h.checks.database).toBe("ok");
    expect(h.checks.redis).toBe("not_configured");
  });
});
