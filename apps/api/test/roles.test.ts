/** Owner protection, and location-based roles: what a Location Manager and a Supervisor can and cannot reach. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { purgeTenant } from "../src/privacy/retention.js";
import { Agent, createSuperAdmin, createTenant, makeApp, PASSWORD, type TestCtx } from "./helpers.js";

let t: TestCtx, A: Awaited<ReturnType<typeof createTenant>>, B: Awaited<ReturnType<typeof createTenant>>;
let admin: Agent, viewer: Agent, adminB: Agent, branch2: string, cam1: string, cam2: string, admin2: string;
const U = "/api/tenant/users", H = "/api/tenant/hygiene", ALL = [1, 2, 3, 4, 5, 6, 7];
const sys = (q: string, p: unknown[] = []) => t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(q, p)).rows);
const camera = async (tenant: string, branch: string, name: string) => (await sys(
  `INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, host, port, rtsp_path, status) VALUES ($1, $2, $3, 'rtsp', 'direct', 'cam.example.com', 554, '/m', 'online') RETURNING id`,
  [tenant, branch, name]))[0].id as string;
const names = async (who: Agent) => (await who.get("/api/tenant/cameras")).json().cameras.map((c: { name: string }) => c.name).sort();
const user = async (id: string) => (await admin.get(U)).json().users.find((u: { id: string }) => u.id === id);

beforeAll(async () => {
  t = await makeApp();
  A = await createTenant(t.db, "RoleA"); B = await createTenant(t.db, "RoleB");
  branch2 = (await sys("INSERT INTO branches (tenant_id, name) VALUES ($1, 'Second') RETURNING id", [A.id]))[0].id;
  cam1 = await camera(A.id, A.branchId, "One"); cam2 = await camera(A.id, branch2, "Two");
  admin2 = (await sys(`INSERT INTO tenant_users (tenant_id, role, email, full_name, password_hash, status)
    SELECT tenant_id, 'client_admin', 'second-' || email, 'Second Admin', password_hash, 'active' FROM tenant_users WHERE id = $1 RETURNING id`, [A.adminId]))[0].id;
  admin = await new Agent(t.app).login(A.adminEmail); viewer = await new Agent(t.app).login(A.viewerEmail); adminB = await new Agent(t.app).login(B.adminEmail);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("location roles", () => {
  it("need a location of the same company", async () => {
    const set = (body: object) => admin.patch(`${U}/${A.viewerId}`, body);
    expect((await set({ position: "location_manager" })).json().error.code).toBe("location_required");
    expect((await set({ position: "location_manager", branchIds: [] })).json().error.code).toBe("location_required");
    expect((await set({ position: "location_manager", branchIds: [B.branchId] })).json().error.code).toBe("invalid_branch");
    expect((await set({ position: "boss", branchIds: [A.branchId] })).statusCode).toBe(400);
    expect((await adminB.patch(`${U}/${A.viewerId}`, { position: "supervisor", branchIds: [B.branchId] })).statusCode).toBe(404);
    expect((await viewer.patch(`${U}/${A.viewerId}`, { position: "supervisor", branchIds: [A.branchId] })).statusCode).toBe(403);
    expect((await user(A.viewerId))).toMatchObject({ position: null, branch_ids: [] });
  });

  it("a Location Manager sees the cameras of the location, also ones added later, and no other", async () => {
    // The permission list cannot be widened together with a role.
    const r = await admin.patch(`${U}/${A.viewerId}`, { position: "location_manager", branchIds: [A.branchId], extraPermissions: ["cameras.manage", "billing.manage"] });
    expect(r.statusCode, r.body).toBe(200);
    expect(await user(A.viewerId)).toMatchObject({ position: "location_manager", branch_ids: [A.branchId], extra_permissions: ["alerts.manage", "support.manage", "hygiene.record", "hygiene.manage"] });
    expect((await viewer.get("/api/auth/me")).json().user).toMatchObject({ position: "location_manager", isOwner: false });
    expect(await names(viewer)).toEqual(["One"]);
    const cam3 = await camera(A.id, A.branchId, "Later");
    expect(await names(viewer)).toEqual(["Later", "One"]);
    await sys("UPDATE cameras SET branch_id = $2 WHERE id = $1", [cam3, branch2]);
    expect(await names(viewer)).toEqual(["One"]);
    expect((await viewer.get(`/api/tenant/cameras/${cam2}`)).statusCode).toBe(404);
    expect((await viewer.get("/api/tenant/branches")).json().branches.map((b: { id: string }) => b.id)).toEqual([A.branchId]);
    const o = (await viewer.get("/api/tenant/overview")).json();
    expect([o.locations.length, o.charts.branchHealth.length, o.cameras.total]).toEqual([1, 1, 1]);
    for (const url of [U, "/api/tenant/billing", "/api/tenant/audit-logs", "/api/tenant/edge-devices", "/api/tenant/alert-escalation"]) expect((await viewer.get(url)).statusCode, url).toBe(403);
    expect((await viewer.patch("/api/tenant/profile", { name: "Hacked" })).statusCode).toBe(403);
  });

  it("sets up kitchen hygiene only at the own location", async () => {
    const task = (branchId: string) => ({ branchId, category: "cleaning", title: "Floor", dueTime: "10:00", days: ALL });
    const own = await viewer.post(`${H}/checklist-items`, task(A.branchId)), other = (await admin.post(`${H}/checklist-items`, task(branch2))).json().id;
    const point = (await admin.post(`${H}/temperature-points`, { branchId: branch2, name: "Fridge", kind: "fridge", minC: null, maxC: 5, times: [] })).json().id;
    expect(own.statusCode, own.body).toBe(201);
    expect((await viewer.post(`${H}/checklist-items`, task(branch2))).statusCode).toBe(404);
    expect((await viewer.put(`${H}/checklist-items/${other}`, task(A.branchId))).statusCode).toBe(404);
    expect((await viewer.del(`${H}/checklist-items/${other}`)).statusCode).toBe(404);
    expect((await viewer.del(`${H}/temperature-points/${point}`)).statusCode).toBe(404);
    // Moving an own task to another location is refused and undone.
    expect((await viewer.put(`${H}/checklist-items/${own.json().id}`, task(branch2))).statusCode).toBe(404);
    const s = (await viewer.get(`${H}/setup`)).json();
    expect([s.branches.length, s.items.length, s.points.length, s.cameras.length, s.canManageCompany]).toEqual([1, 1, 0, 1, false]);
    expect((await viewer.post(`${H}/starter`, { branchId: branch2, replace: true })).statusCode).toBe(404);
    expect((await viewer.post(`${H}/packs`, { branchId: branch2, pack: "hotel" })).statusCode).toBe(404);
    expect((await admin.put(`${H}/schedules/${cam2}`, { times: ["10:00"], days: ALL })).statusCode).toBe(200);
    expect((await viewer.put(`${H}/schedules/${cam2}`, { times: ["11:00"], days: ALL })).statusCode).toBe(404);
    expect((await viewer.del(`${H}/schedules/${cam2}`)).statusCode).toBe(404);
    expect((await viewer.put(`${H}/schedules/${cam1}`, { times: ["11:00"], days: ALL })).statusCode).toBe(200);
    // Company-wide settings stay with Client Admins.
    expect((await viewer.put(`${H}/settings`, { photoDays: 30 })).statusCode).toBe(403);
    expect((await viewer.put(`${H}/shifts`, { shifts: [{ name: "A", start: "09:00" }] })).statusCode).toBe(403);
    expect((await viewer.get("/api/tenant/training")).statusCode).toBe(403);
    expect((await viewer.get(`${H}/compliance?branchId=${branch2}`)).statusCode).toBe(404);
  });

  it("a location without cameras still works for its people", async () => {
    const empty = (await sys("INSERT INTO branches (tenant_id, name) VALUES ($1, 'Empty') RETURNING id", [A.id]))[0].id;
    await admin.patch(`${U}/${A.viewerId}`, { branchIds: [empty] });
    expect(await names(viewer)).toEqual([]);
    expect((await viewer.get(`${H}/day?branchId=${empty}`)).statusCode).toBe(200);
    expect((await viewer.get(`${H}/day?branchId=${A.branchId}`)).statusCode).toBe(404);
    await admin.patch(`${U}/${A.viewerId}`, { branchIds: [A.branchId] });
  });

  it("a Supervisor records and handles alerts but does not set anything up", async () => {
    expect((await admin.patch(`${U}/${A.viewerId}`, { position: "supervisor" })).statusCode).toBe(200);
    expect((await user(A.viewerId))).toMatchObject({ position: "supervisor", extra_permissions: ["alerts.manage", "hygiene.record"], branch_ids: [A.branchId] });
    expect((await viewer.get(`${H}/setup`)).statusCode).toBe(403);
    expect((await viewer.get(`${H}/day`)).json()).toMatchObject({ canRecord: true, canManage: false });
  });

  it("going back to a plain Viewer or on to admin leaves no hidden rights", async () => {
    await admin.patch(`${U}/${A.viewerId}`, { position: null, branchIds: [] });
    expect(await user(A.viewerId)).toMatchObject({ position: null, extra_permissions: [], branch_ids: [] });
    expect(await names(viewer)).toEqual([]);
    await admin.patch(`${U}/${A.viewerId}`, { extraPermissions: ["alerts.manage"] });
    await admin.patch(`${U}/${A.viewerId}`, { fullName: "New Name" });
    expect((await user(A.viewerId)).extra_permissions).toEqual(["alerts.manage"]);
    await admin.patch(`${U}/${A.viewerId}`, { position: "supervisor", branchIds: [A.branchId] });
    await admin.patch(`${U}/${A.viewerId}`, { role: "client_admin" });
    expect(await user(A.viewerId)).toMatchObject({ role: "client_admin", position: null, extra_permissions: [], branch_ids: [] });
  });

  it("invites with a role, and grants are isolated by row-level security too", async () => {
    const body = { fullName: "New Manager", email: `lm-${A.slug}@x.test`, role: "client_viewer", position: "location_manager" };
    expect((await admin.post(U, body)).json().error.code).toBe("location_required");
    expect((await admin.post(U, { ...body, branchIds: [B.branchId] })).json().error.code).toBe("invalid_branch");
    const r = await admin.post(U, { ...body, branchIds: [branch2] });
    expect(r.statusCode, r.body).toBe(201);
    expect(await user(r.json().user.id)).toMatchObject({ position: "location_manager", branch_ids: [branch2], status: "invited" });
    const seen = async (tenantId: string) => t.db.tx({ tenantId, userId: null, isPlatformAdmin: false }, async (c) =>
      (await c.query("SELECT (SELECT count(*)::int FROM user_branch_grants) AS g, (SELECT count(*)::int FROM user_visible_cameras) AS c, (SELECT count(*)::int FROM user_visible_branches) AS b")).rows[0]);
    expect(await seen(B.id)).toEqual({ g: 0, c: 0, b: 0 });
    expect((await seen(A.id)).g).toBe(1);
  });
});

describe("owner", () => {
  it("other admins cannot remove, demote, disable or reset the owner", async () => {
    const other = await new Agent(t.app).login(`second-${A.adminEmail}`);
    for (const r of [await other.del(`${U}/${A.adminId}`), await other.patch(`${U}/${A.adminId}`, { role: "client_viewer" }), await other.patch(`${U}/${A.adminId}`, { status: "disabled" }),
      await other.patch(`${U}/${A.adminId}`, { fullName: "X" }), await other.post(`${U}/${A.adminId}/2fa/reset`), await other.post(`${U}/${admin2}/make-owner`, { password: PASSWORD })]) expect(r.statusCode).toBe(403);
    expect((await user(A.adminId))).toMatchObject({ is_owner: true, role: "client_admin", status: "active" });
  });

  it("the owner hands over with the password, to an active admin of the same company", async () => {
    const give = (id: string, password = PASSWORD) => admin.post(`${U}/${id}/make-owner`, { password });
    expect((await give(admin2, "wrong")).statusCode).toBe(400);
    expect((await give(B.adminId)).statusCode).toBe(404);
    expect((await give(admin2)).statusCode).toBe(200);
    expect((await user(admin2)).is_owner).toBe(true);
    expect((await user(A.adminId))).toMatchObject({ is_owner: false, role: "client_admin" });
    expect((await give(admin2)).statusCode).toBe(403);
  });

  it("the Super Admin can name a new owner; clients cannot use that route", async () => {
    const boss = await new Agent(t.app).login(await createSuperAdmin(t.db));
    expect((await admin.post(`/api/platform/tenants/${A.id}/users/${A.adminId}/make-owner`)).statusCode).toBe(403);
    expect((await boss.post(`/api/platform/tenants/${A.id}/users/${B.adminId}/make-owner`)).statusCode).toBe(404);
    expect((await boss.post(`/api/platform/tenants/${A.id}/users/${A.adminId}/make-owner`)).statusCode).toBe(200);
    expect((await sys("SELECT id FROM tenant_users WHERE tenant_id = $1 AND is_owner", [A.id])).map((x) => x.id)).toEqual([A.adminId]);
  });
});

it("closing a company also removes the owner's personal data", async () => {
  const gone = await createTenant(t.db, "RoleGone");
  await t.db.tx(SYSTEM_CONTEXT, (c) => purgeTenant(c, gone.id));
  expect(await sys("SELECT is_owner, full_name, status FROM tenant_users WHERE id = $1", [gone.adminId])).toEqual([{ is_owner: false, full_name: "Deleted user", status: "disabled" }]);
});
