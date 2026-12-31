/**
 * Tenant isolation: Client A must never read or change Client B's data, through the API or
 * directly in the database as the runtime role.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { Agent, createSuperAdmin, createTenant, makeApp, type TestCtx } from "./helpers.js";

let t: TestCtx;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
let adminA: Agent;
let adminB: Agent;
let viewerA: Agent;

beforeAll(async () => {
  t = await makeApp();
  A = await createTenant(t.db, "Alpha");
  B = await createTenant(t.db, "Bravo");
  adminA = await new Agent(t.app).login(A.adminEmail);
  adminB = await new Agent(t.app).login(B.adminEmail);
  viewerA = await new Agent(t.app).login(A.viewerEmail);
  // A camera in B, to prove cameras are isolated too.
  await t.db.tx(SYSTEM_CONTEXT, (c) => c.query(
    "INSERT INTO cameras (tenant_id, branch_id, name, protocol) VALUES ($1, $2, 'B Gate', 'rtsp')", [B.id, B.branchId]));
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("API isolation", () => {
  it("lists only the caller's own branches, users and profile", async () => {
    const branches = (await adminA.get("/api/tenant/branches")).json().branches;
    expect(branches.map((b: { id: string }) => b.id)).toEqual([A.branchId]);
    const users = (await adminA.get("/api/tenant/users")).json().users;
    expect(users.every((u: { email: string }) => u.email.endsWith(`${A.slug}.test`))).toBe(true);
    expect((await adminA.get("/api/tenant/profile")).json().id).toBe(A.id);
  });

  it("A cannot update or delete B's branch by ID (404, B unchanged)", async () => {
    expect((await adminA.patch(`/api/tenant/branches/${B.branchId}`, { name: "Hijacked" })).statusCode).toBe(404);
    expect((await adminA.del(`/api/tenant/branches/${B.branchId}`)).statusCode).toBe(404);
    const bBranches = (await adminB.get("/api/tenant/branches")).json().branches;
    expect(bBranches[0].name).toBe("Bravo HQ");
  });

  it("A cannot modify, remove or re-invite B's users", async () => {
    expect((await adminA.patch(`/api/tenant/users/${B.viewerId}`, { status: "disabled" })).statusCode).toBe(404);
    expect((await adminA.del(`/api/tenant/users/${B.viewerId}`)).statusCode).toBe(404);
    expect((await adminA.post(`/api/tenant/users/${B.viewerId}/resend-invite`)).statusCode).toBe(404);
  });

  it("ignores a tenant ID smuggled into the request body", async () => {
    const res = await adminA.post("/api/tenant/branches", { name: "Smuggled", tenantId: B.id, tenant_id: B.id });
    expect(res.statusCode).toBe(201);
    expect(res.json().tenant_id).toBe(A.id);
  });

  it("dashboard counts only the caller's cameras", async () => {
    expect((await adminA.get("/api/tenant/overview")).json().cameras.total).toBe(0);
    // Another company's location shows nothing: no cameras, names or counts.
    expect((await adminA.get(`/api/tenant/overview?branchId=${B.branchId}`)).json()).toMatchObject({ cameras: { total: 0 }, network: [], charts: { branchHealth: [] } });
    expect((await adminA.get("/api/tenant/overview?branchId=x' OR 1=1")).statusCode).toBe(400);
    expect((await adminB.get("/api/tenant/overview")).json().cameras.total).toBe(1);
  });

  it("client users cannot reach any Super Admin route", async () => {
    for (const url of ["/api/platform/overview", "/api/platform/tenants", `/api/platform/tenants/${B.id}`, "/api/platform/plans"]) {
      expect((await adminA.get(url)).statusCode).toBe(403);
    }
    expect((await adminA.post(`/api/platform/tenants/${B.id}/suspend`, { reason: "attack" })).statusCode).toBe(403);
  });

  it("Super Admin cannot use client routes as if they were a tenant", async () => {
    const owner = await new Agent(t.app).login(await createSuperAdmin(t.db));
    expect((await owner.get("/api/tenant/branches")).statusCode).toBe(403);
  });
});

describe("Viewer restrictions", () => {
  it("viewer can read dashboard and branches but not manage anything", async () => {
    expect((await viewerA.get("/api/tenant/overview")).statusCode).toBe(200);
    expect((await viewerA.get("/api/tenant/overview")).json().subscription).toBeNull();
    expect((await viewerA.get("/api/tenant/branches")).statusCode).toBe(200);
    expect((await viewerA.post("/api/tenant/branches", { name: "Nope" })).statusCode).toBe(403);
    expect((await viewerA.get("/api/tenant/users")).statusCode).toBe(403);
    expect((await viewerA.get("/api/tenant/subscription")).statusCode).toBe(403);
    expect((await viewerA.patch("/api/tenant/profile", { name: "Renamed" })).statusCode).toBe(403);
    expect((await viewerA.get("/api/tenant/audit-logs")).statusCode).toBe(403);
  });

  it("an explicitly granted permission takes effect; ungrantable ones are refused", async () => {
    const bad = await adminA.patch(`/api/tenant/users/${A.viewerId}`, { extraPermissions: ["users.manage"] });
    expect(bad.statusCode).toBe(400);
    expect((await adminA.patch(`/api/tenant/users/${A.viewerId}`, { extraPermissions: ["billing.manage"] })).statusCode).toBe(200);
    expect((await viewerA.get("/api/tenant/subscription")).statusCode).toBe(200);
    expect((await viewerA.get("/api/tenant/users")).statusCode).toBe(403);
  });
});

describe("database-level isolation (runtime role, RLS)", () => {
  const tenantTables = [
    "tenant_users", "user_sessions", "branches", "subscriptions", "audit_logs", "cameras", "camera_credentials",
    "camera_streams", "camera_health", "detection_zones", "ai_rules", "alerts", "alert_actions", "ai_events",
    "recordings_metadata", "invoices", "payments", "notifications", "support_tickets", "usage_records",
  ];

  it("with A's context, no table returns any of B's rows", async () => {
    await t.db.tx({ tenantId: A.id, userId: A.adminId, isPlatformAdmin: false }, async (c) => {
      for (const table of tenantTables) {
        const r = await c.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [B.id]);
        expect(r.rows[0].n, table).toBe(0);
      }
      expect((await c.query("SELECT count(*)::int AS n FROM tenants WHERE id = $1", [B.id])).rows[0].n).toBe(0);
    });
  });

  it("with no context at all, tenant data is invisible (closed by default)", async () => {
    await t.db.tx({ tenantId: null, userId: null, isPlatformAdmin: false }, async (c) => {
      expect((await c.query("SELECT count(*)::int AS n FROM branches")).rows[0].n).toBe(0);
      expect((await c.query("SELECT count(*)::int AS n FROM tenant_users")).rows[0].n).toBe(0);
    });
  });

  it("A cannot insert rows carrying B's tenant_id", async () => {
    await expect(t.db.tx({ tenantId: A.id, userId: A.adminId, isPlatformAdmin: false }, (c) =>
      c.query("INSERT INTO branches (tenant_id, name) VALUES ($1, 'Injected')", [B.id]))).rejects.toThrow(/row-level security/);
  });

  it("A cannot change its own tenant status (suspension is platform-only)", async () => {
    await expect(t.db.tx({ tenantId: A.id, userId: A.adminId, isPlatformAdmin: false }, (c) =>
      c.query("UPDATE tenants SET status = 'suspended' WHERE id = $1", [A.id]))).rejects.toThrow(/platform administrator/);
  });

  it("composite foreign keys stop a camera in A from pointing at B's branch, even for the platform", async () => {
    await expect(t.db.tx(SYSTEM_CONTEXT, (c) =>
      c.query("INSERT INTO cameras (tenant_id, branch_id, name, protocol) VALUES ($1, $2, 'Cross', 'rtsp')", [A.id, B.branchId])))
      .rejects.toThrow(/foreign key/);
  });

  it("audit logs are append-only for the runtime role", async () => {
    await expect(t.db.tx(SYSTEM_CONTEXT, (c) => c.query("UPDATE audit_logs SET action = 'tampered'"))).rejects.toThrow(/permission denied/);
    await expect(t.db.tx(SYSTEM_CONTEXT, (c) => c.query("DELETE FROM audit_logs"))).rejects.toThrow(/permission denied/);
  });

  it("the login lookup function does not leak platform context into the caller's transaction", async () => {
    await t.db.tx({ tenantId: A.id, userId: null, isPlatformAdmin: false }, async (c) => {
      await c.query("SELECT * FROM auth_find_user_for_login($1)", [B.adminEmail]);
      expect((await c.query("SELECT count(*)::int AS n FROM branches WHERE tenant_id = $1", [B.id])).rows[0].n).toBe(0);
    });
  });
});
