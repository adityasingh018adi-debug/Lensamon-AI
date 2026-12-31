/** Fix-it tasks: from a problem to a checked fix, and who may see and do what. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { remindOverdueTasks } from "../src/workers/tasks.js";
import { istDay } from "../src/workers/rollup.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

let t: TestCtx, A: Awaited<ReturnType<typeof createTenant>>, B: Awaited<ReturnType<typeof createTenant>>;
let admin: Agent, cook: Agent, sup: Agent, adminB: Agent, supId: string, JPEG: string, branch2: string, cam: string, hidden: string, alert: string, hiddenAlert: string;
const sys = async (q: string, p: unknown[] = []) => (await t.db.tx(SYSTEM_CONTEXT, (c) => c.query(q, p))).rows;
const U = "/api/tenant/tasks";
const make = async (who: Agent, b: object) => { const r = await who.post(U, { branchId: A.branchId, title: "Clean the drain", ...b }); expect([r.statusCode, r.body]).toEqual([201, expect.any(String)]); return r.json().id as string; };
const told = (task: string, channel = "in_app") => sys("SELECT u.email, n.template, n.subject FROM notifications n JOIN tenant_users u ON u.id = n.user_id WHERE n.task_id = $1 AND n.channel = $2 ORDER BY n.created_at", [task, channel]);
const soon = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

beforeAll(async () => {
  JPEG = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=1", "-frames:v", "1", "-f", "mjpeg", "-"]).toString("base64");
  t = await makeApp();
  A = await createTenant(t.db, "TaskA"); B = await createTenant(t.db, "TaskB");
  branch2 = (await sys("INSERT INTO branches (tenant_id, name) VALUES ($1, 'Second kitchen') RETURNING id", [A.id]))[0].id;
  const mk = async (b: string, n: string) => (await sys("INSERT INTO cameras (tenant_id, branch_id, name, protocol, status) VALUES ($1, $2, $3, 'rtsp', 'online') RETURNING id", [A.id, b, n]))[0].id as string;
  cam = await mk(A.branchId, "Prep table"); hidden = await mk(branch2, "Cold room");
  const al = async (c: string, b: string) => (await sys(`INSERT INTO alerts (tenant_id, camera_id, branch_id, detection_type, priority, title, first_seen_at, last_seen_at, dedup_key) VALUES ($1, $2, $3, 'person', 'high', 'x', now(), now(), gen_random_uuid()::text) RETURNING id`, [A.id, c, b]))[0].id as string;
  alert = await al(cam, A.branchId); hiddenAlert = await al(hidden, branch2);
  // The Viewer becomes a supervisor of the first kitchen; a second person is a plain Viewer there.
  supId = A.viewerId;
  await sys(`UPDATE tenant_users SET position = 'supervisor', extra_permissions = '["alerts.manage","hygiene.record"]' WHERE id = $1`, [supId]);
  const plain = (await sys(`INSERT INTO tenant_users (tenant_id, role, email, full_name, password_hash, status) SELECT tenant_id, role, 'plain-' || email, 'Plain Viewer', password_hash, 'active' FROM tenant_users WHERE id = $1 RETURNING id, email`, [supId]))[0];
  for (const u of [supId, plain.id]) await sys("INSERT INTO user_branch_grants (tenant_id, user_id, branch_id) VALUES ($1, $2, $3)", [A.id, u, A.branchId]);
  admin = await new Agent(t.app).login(A.adminEmail); sup = await new Agent(t.app).login(A.viewerEmail); cook = await new Agent(t.app).login(plain.email); adminB = await new Agent(t.app).login(B.adminEmail);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("from problem to fix", () => {
  it("give, finish with a photo, send back, finish again, approve; everyone is told at the right moment", async () => {
    const id = await make(admin, { source: "alert", sourceId: alert, title: "Move the boxes", assigneeId: supId, dueAt: soon(60), photoRequired: true });
    expect(await told(id)).toEqual([{ email: A.viewerEmail, template: "task.assigned", subject: "Task for you: Move the boxes" }]);
    expect((await sup.get("/api/tenant/notifications")).json().notifications[0].href).toBe(`/app/tasks/${id}`);
    expect((await sup.post(`${U}/${id}/done`, {})).json().error.code).toBe("photo_required");
    expect((await sup.post(`${U}/${id}/done`, { photoJpeg: Buffer.from("not a jpeg").toString("base64") })).json().error.code).toBe("bad_photo");
    expect((await sup.post(`${U}/${id}/done`, { note: "Moved", photoJpeg: JPEG })).statusCode).toBe(200);
    expect((await sup.post(`${U}/${id}/done`, { photoJpeg: JPEG })).statusCode).toBe(409);
    expect((await told(id)).at(-1)).toEqual({ email: A.adminEmail, template: "task.done", subject: "Ready to check: Move the boxes" });
    const photo = await admin.get(`${U}/${id}/photo/after`);
    expect([photo.statusCode, photo.headers["content-type"], photo.rawPayload.toString("base64") === JPEG]).toEqual([200, "image/jpeg", true]);
    // The person who did it cannot approve it.
    expect((await sup.post(`${U}/${id}/review`, { result: "approve" })).statusCode).toBe(403);
    expect((await admin.post(`${U}/${id}/review`, { result: "send_back" })).statusCode).toBe(400);
    expect((await admin.post(`${U}/${id}/review`, { result: "send_back", note: "One box is left" })).statusCode).toBe(200);
    expect((await told(id)).at(-1)).toMatchObject({ email: A.viewerEmail, template: "task.sent_back" });
    await sup.post(`${U}/${id}/done`, { photoJpeg: JPEG });
    expect((await admin.post(`${U}/${id}/review`, { result: "approve" })).statusCode).toBe(200);
    const d = (await admin.get(`${U}/${id}`)).json();
    expect(d.task).toMatchObject({ status: "approved", camera: "Prep table", has_after: true, done_name: "TaskA Viewer", closed_name: "TaskA Admin" });
    expect(d.events.map((e: { action: string }) => e.action)).toEqual(["created", "done", "sent_back", "done", "approved"]);
    expect((await admin.post(`${U}/${id}/cancel`, {})).statusCode).toBe(409);
  });
  it("one running task per problem; a new one is possible after it is closed", async () => {
    const id = await make(admin, { source: "alert", sourceId: alert });
    expect((await admin.post(U, { source: "alert", sourceId: alert, title: "Again" })).json().error.code).toBe("task_exists");
    expect((await admin.get(`${U}?show=all&alertId=${alert}`)).json().tasks[0].id).toBeTruthy();
    await admin.post(`${U}/${id}/cancel`, { note: "Not needed" });
    await admin.post(`${U}/${await make(admin, { source: "alert", sourceId: alert })}/cancel`, {});
  });
  it("works from a failed checklist item and a temperature, and keeps the location of the record", async () => {
    const item = (await sys("INSERT INTO hygiene_checklist_items (tenant_id, branch_id, category, title, due_time, days) VALUES ($1, $2, 'cleaning', 'Floor', '09:00', '{1,2,3,4,5,6,7}') RETURNING id", [A.id, A.branchId]))[0].id;
    const entry = (await sup.post(`/api/tenant/hygiene/checklist-items/${item}/entry`, { result: "problem", note: "Drain blocked", photoJpeg: JPEG })).json().id;
    const id = await make(sup, { source: "checklist", sourceId: entry, branchId: branch2, title: "Clear the drain" });
    const d = (await sup.get(`${U}/${id}`)).json();
    expect(d.task).toMatchObject({ branch_id: A.branchId, has_before: true, has_after: false });
    expect((await sup.get(`${U}/${id}/photo/before`)).statusCode).toBe(200);
    expect((await sup.get(`${U}/${id}/photo/after`)).statusCode).toBe(404);
    const point = (await sys("INSERT INTO hygiene_temperature_points (tenant_id, branch_id, name, kind, max_c) VALUES ($1, $2, 'Fridge', 'fridge', 5) RETURNING id", [A.id, A.branchId]))[0].id;
    await sup.post(`/api/tenant/hygiene/temperature-points/${point}/readings`, { valueC: 9, note: "Door was open" });
    const day = (await sup.get(`/api/tenant/hygiene/day?day=${istDay(new Date())}`)).json();
    const reading = day.temperatures.find((x: { point_id: string }) => x.point_id === point);
    expect(reading).toMatchObject({ value_c: 9, status: "breach", name: "Fridge", log_id: expect.any(String) });
    await make(sup, { source: "temperature", sourceId: reading.log_id, title: "Check the fridge door" });
  });
  it("tells people once when it is late, again only after a new due time", async () => {
    const id = await make(admin, { assigneeId: supId, dueAt: soon(5) }), nobody = await make(admin, { dueAt: soon(5) });
    const log = { warn: () => {} }, late = () => remindOverdueTasks(t.db, "https://app.test", log);
    await sys("UPDATE tasks SET due_at = now() - interval '1 minute' WHERE id = ANY($1::uuid[])", [[id, nobody]]);
    await Promise.all([late(), late()]); await late();
    const lateFor = async (x: string) => (await told(x)).filter((n) => n.template === "task.overdue").map((n) => n.email).sort();
    expect(await lateFor(id)).toEqual([A.adminEmail, A.viewerEmail].sort());
    expect(await lateFor(nobody)).toEqual([A.adminEmail]);
    expect((await admin.get(`${U}?show=overdue`)).json().tasks.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([id, nobody]));
    expect((await admin.patch(`${U}/${id}`, { dueAt: soon(30) })).statusCode).toBe(200);
    await sys("UPDATE tasks SET due_at = now() - interval '1 minute' WHERE id = $1", [id]);
    await late();
    expect(await lateFor(id)).toHaveLength(4);
  });
  it("email follows the plan and the person's own setting", async () => {
    const paid = (await sys("SELECT id FROM subscription_plans WHERE features ? 'email_alerts' LIMIT 1"))[0].id;
    await sys("UPDATE subscriptions SET plan_id = $2 WHERE tenant_id = $1", [A.id, paid]);
    expect(await told(await make(admin, { assigneeId: supId }), "email")).toMatchObject([{ email: A.viewerEmail }]);
    await sys("UPDATE tenant_users SET alert_email_min_priority = 'none' WHERE id = $1", [supId]);
    expect(await told(await make(admin, { assigneeId: supId }), "email")).toEqual([]);
  });
});

describe("who may do what", () => {
  it("a supervisor sees and gives tasks only for their own location and cameras", async () => {
    const far = await make(admin, { branchId: branch2, title: "Secret far task" }), farAlert = await make(admin, { source: "alert", sourceId: hiddenAlert, title: "Secret camera task" });
    for (const id of [far, farAlert]) for (const r of [await sup.get(`${U}/${id}`), await sup.post(`${U}/${id}/done`, {}), await sup.post(`${U}/${id}/comments`, { note: "x" })]) expect(r.statusCode).toBe(404);
    expect((await sup.get(`${U}?show=all`)).body).not.toContain("Secret");
    expect((await sup.post(U, { branchId: branch2, title: "Nope" })).statusCode).toBe(404);
    expect((await sup.post(U, { source: "alert", sourceId: hiddenAlert, title: "Nope" })).statusCode).toBe(404);
    expect((await admin.post(U, { branchId: branch2, title: "Wrong person", assigneeId: supId })).json().error.code).toBe("not_assignable");
    expect((await sup.get(`${U}/people?branchId=${A.branchId}`)).json().people.map((p: { name: string }) => p.name)).toEqual(["TaskA Admin", "TaskA Viewer"]);
    // A task about a hidden camera stays hidden, even at a location the person can see.
    const inside = (await sys("INSERT INTO cameras (tenant_id, branch_id, name, protocol, status) VALUES ($1, $2, 'Safe', 'rtsp', 'online') RETURNING id", [A.id, A.branchId]))[0].id;
    await sys("DELETE FROM user_branch_grants WHERE user_id = $1", [supId]); await sys("INSERT INTO user_camera_grants (tenant_id, user_id, camera_id) VALUES ($1, $2, $3)", [A.id, supId, cam]);
    await sys("INSERT INTO tasks (tenant_id, branch_id, camera_id, source, title) VALUES ($1, $2, $3, 'manual', 'Secret safe task')", [A.id, A.branchId, inside]);
    expect((await sup.get(`${U}?show=all`)).body).not.toContain("Secret");
    expect((await sup.get(`${U}?show=all`)).json().tasks.length).toBeGreaterThan(0);
    await sys("INSERT INTO user_branch_grants (tenant_id, user_id, branch_id) VALUES ($1, $2, $3)", [A.id, supId, A.branchId]);
  });
  it("a plain Viewer reads but changes nothing; a supervisor changes only tasks they gave, but may take one", async () => {
    const id = await make(admin, {});
    expect((await cook.get(`${U}/${id}`)).json()).toMatchObject({ canWork: false, canManage: false, canCheck: false, people: [] });
    for (const r of [await cook.post(U, { branchId: A.branchId, title: "No" }), await cook.post(`${U}/${id}/done`, {}), await cook.post(`${U}/${id}/comments`, { note: "x" }), await cook.patch(`${U}/${id}`, { title: "No" }), await cook.get(`${U}/people?branchId=${A.branchId}`)]) expect(r.statusCode).toBe(403);
    expect((await sup.patch(`${U}/${id}`, { title: "Changed" })).statusCode).toBe(403);
    expect((await sup.post(`${U}/${id}/cancel`, {})).statusCode).toBe(403);
    expect((await sup.patch(`${U}/${id}`, { assigneeId: supId })).statusCode).toBe(200);
    const own = await make(sup, { details: "Behind the fryer", priority: "low" });
    expect((await sup.patch(`${U}/${own}`, { title: "Changed" })).statusCode).toBe(200);
    expect((await sup.get(`${U}/${own}`)).json().task).toMatchObject({ title: "Changed", details: "Behind the fryer", priority: "low", assigned_to: null });
    expect((await sup.patch(`${U}/${own}`, {})).statusCode).toBe(400);
    await sup.post(`${U}/${own}/done`, {});
    expect((await sup.post(`${U}/${own}/review`, { result: "approve" })).statusCode).toBe(403);
    expect((await sup.patch(`${U}/${own}`, { title: "Late change" })).statusCode).toBe(409);
  });
  it("another company cannot see, change or link to anything", async () => {
    const id = await make(admin, {});
    for (const r of [await adminB.get(`${U}/${id}`), await adminB.post(`${U}/${id}/done`, {}), await adminB.patch(`${U}/${id}`, { title: "x!" }), await adminB.post(`${U}/${id}/cancel`, {}), await adminB.get(`${U}/${id}/photo/before`),
      await adminB.post(U, { source: "alert", sourceId: alert, title: "x!" }), await adminB.post(U, { branchId: A.branchId, title: "x!" })]) expect(r.statusCode).toBe(404);
    expect((await adminB.post(U, { branchId: B.branchId, title: "Mine", assigneeId: supId })).statusCode).toBe(400);
    expect((await adminB.get(`${U}?show=all`)).json().tasks).toEqual([]);
  });
  it("refuses a due time in the past", async () => {
    expect((await admin.post(U, { branchId: A.branchId, title: "Old", dueAt: soon(-60) })).statusCode).toBe(400);
  });
});
