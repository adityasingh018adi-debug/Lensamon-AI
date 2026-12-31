/** Camera round: marking cameras OK or as a problem, and who may do it. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

let t: TestCtx, A: Awaited<ReturnType<typeof createTenant>>, B: Awaited<ReturnType<typeof createTenant>>;
let admin: Agent, viewer: Agent, adminB: Agent, JPEG: string, cam2: string, cam10: string, hidden: string;
const sys = async (q: string, p: unknown[] = []) => (await t.db.tx(SYSTEM_CONTEXT, (c) => c.query(q, p))).rows;
const U = "/api/tenant/camera-round";
type Cam = { id: string; name: string; review: { result: string; reason: string | null; by: string; taskId: string | null } | null; tasks: { id: string; title: string }[] };
const list = async (who: Agent) => (await who.get(U)).json() as { cameras: Cam[]; canMark: boolean };
const one = async (who: Agent, id: string) => (await list(who)).cameras.find((c) => c.id === id)!;

beforeAll(async () => {
  JPEG = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=1", "-frames:v", "1", "-f", "mjpeg", "-"]).toString("base64");
  t = await makeApp();
  A = await createTenant(t.db, "RoundA"); B = await createTenant(t.db, "RoundB");
  const mk = async (n: string) => (await sys("INSERT INTO cameras (tenant_id, branch_id, name, protocol, status) VALUES ($1, $2, $3, 'rtsp', 'online') RETURNING id", [A.id, A.branchId, n]))[0].id as string;
  cam10 = await mk("Channel 10"); cam2 = await mk("Channel 2"); hidden = await mk("Office");
  for (const c of [cam2, cam10]) await sys("INSERT INTO user_camera_grants (tenant_id, user_id, camera_id) VALUES ($1, $2, $3)", [A.id, A.viewerId, c]);
  admin = await new Agent(t.app).login(A.adminEmail); viewer = await new Agent(t.app).login(A.viewerEmail); adminB = await new Agent(t.app).login(B.adminEmail);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("camera round", () => {
  it("lists cameras in number order, none marked", async () => {
    const r = await list(admin);
    expect(r.cameras.map((c) => c.name)).toEqual(["Channel 2", "Channel 10", "Office"]);
    expect(r.cameras.every((c) => c.review === null && c.tasks.length === 0)).toBe(true);
    expect(r.canMark).toBe(true);
  });
  it("OK leaves no task; the newest mark of today counts, and yesterday's does not", async () => {
    expect((await admin.post(`${U}/${cam2}`, { result: "ok", reason: "ignored", photoJpeg: JPEG })).json()).toEqual({ taskId: null });
    expect(await one(admin, cam2)).toMatchObject({ review: { result: "ok", reason: null, by: "RoundA Admin", taskId: null }, tasks: [] });
    await sys("UPDATE camera_reviews SET created_at = now() - interval '25 hours' WHERE camera_id = $1", [cam2]);
    expect((await one(admin, cam2)).review).toBeNull();
  });
  it("a problem needs a reason, and becomes a task with the picture; later OK does not close it", async () => {
    for (const b of [{ result: "problem" }, { result: "problem", reason: "  " }, { result: "bad" }, { result: "problem", reason: "Dirty", photoJpeg: Buffer.from("no").toString("base64") }])
      expect((await admin.post(`${U}/${cam10}`, b)).statusCode).toBe(400);
    const { taskId } = (await admin.post(`${U}/${cam10}`, { result: "problem", reason: "Dirty floor", photoJpeg: JPEG })).json();
    expect(await one(admin, cam10)).toMatchObject({ review: { result: "problem", reason: "Dirty floor", taskId }, tasks: [{ id: taskId, title: "Dirty floor" }] });
    expect((await admin.get(`/api/tenant/tasks/${taskId}`)).json().task).toMatchObject({ source: "camera", camera: "Channel 10", priority: "high", has_before: true, assigned_to: null });
    const pic = await admin.get(`/api/tenant/tasks/${taskId}/photo/before`);
    expect([pic.statusCode, pic.headers["content-type"]]).toEqual([200, "image/jpeg"]);
    await admin.post(`${U}/${cam10}`, { result: "ok" });
    expect(await one(admin, cam10)).toMatchObject({ review: { result: "ok" }, tasks: [{ id: taskId }] });
    const long = `${"Boxes near the door. ".repeat(12)}End`;
    const second = (await admin.post(`${U}/${cam10}`, { result: "problem", reason: long })).json().taskId;
    const task = (await admin.get(`/api/tenant/tasks/${second}`)).json().task;
    expect([task.title.length, task.details]).toEqual([200, long]);
  });
  it("a plain Viewer sees only their cameras and cannot mark; a supervisor can, and gets a task given to them", async () => {
    const r = await list(viewer);
    expect([r.canMark, r.cameras.map((c) => c.name)]).toEqual([false, ["Channel 2", "Channel 10"]]);
    expect((await viewer.post(`${U}/${cam2}`, { result: "ok" })).statusCode).toBe(403);
    expect((await viewer.get(`${U}/${cam2}/people`)).statusCode).toBe(403);
    await sys(`UPDATE tenant_users SET extra_permissions = '["hygiene.record"]' WHERE id = $1`, [A.viewerId]);
    expect((await viewer.post(`${U}/${cam2}`, { result: "ok" })).statusCode).toBe(201);
    expect((await viewer.post(`${U}/${hidden}`, { result: "ok" })).statusCode).toBe(404);
    expect((await admin.get(`${U}/${cam2}/people`)).json().people.map((p: { name: string }) => p.name)).toEqual(["RoundA Admin", "RoundA Viewer"]);
    const { taskId } = (await admin.post(`${U}/${cam2}`, { result: "problem", reason: "No cap", assigneeId: A.viewerId })).json();
    expect(await sys("SELECT user_id, template FROM notifications WHERE task_id = $1 AND channel = 'in_app'", [taskId])).toEqual([{ user_id: A.viewerId, template: "task.assigned" }]);
    expect((await admin.post(`${U}/${hidden}`, { result: "problem", reason: "No cap", assigneeId: A.viewerId })).json().error.code).toBe("not_assignable");
    expect(await sys("SELECT 1 FROM camera_reviews WHERE camera_id = $1", [hidden])).toEqual([]);
  });
  it("standard rules show on every camera by default, and can be changed per camera by someone who sets up cameras", async () => {
    const rules = async (id: string) => ((await one(admin, id)) as Cam & { rules: string[] }).rules, S = `${U}/standards`;
    expect((await rules(cam2)).length).toBeGreaterThan(8);
    expect(await rules(cam2)).toEqual(await rules(hidden));
    const put = (b: unknown, who = admin) => who.request("PUT" as never, S, b as object);
    expect((await put({ rules: [{ text: "Oven is off", cameraIds: null }, { text: "Fridge door is closed", cameraIds: [cam2] }] })).statusCode).toBe(200);
    expect([await rules(cam2), await rules(cam10)]).toEqual([["Oven is off", "Fridge door is closed"], ["Oven is off"]]);
    for (const bad of [[{ text: "x", cameraIds: null }], [{ text: "Same", cameraIds: null }, { text: "same", cameraIds: null }]]) expect((await put({ rules: bad })).statusCode).toBe(400);
    expect((await put({ rules: [{ text: "Not mine", cameraIds: [cam2] }] }, adminB)).json().error.code).toBe("camera_not_found");
    expect((await viewer.get(S)).statusCode).toBe(403);
    expect((await put({ rules: [] }, viewer)).statusCode).toBe(403);
    expect((await adminB.get(S)).json().rules.length).toBeGreaterThan(8);
    expect((await put({ rules: [] })).statusCode).toBe(200);
    expect(await rules(cam2)).toEqual([]);
    await sys("INSERT INTO ai_rules (tenant_id, camera_id, name, detection_type) VALUES ($1, $2, 'After closing', 'person')", [A.id, cam2]);
    await sys("UPDATE cameras SET ai_enabled = true WHERE id = $1", [cam2]);
    expect(await one(admin, cam2)).toMatchObject({ ai_rules: [{ name: "After closing" }] });
  });
  it("another company sees and marks nothing", async () => {
    expect((await list(adminB)).cameras).toEqual([]);
    for (const r of [await adminB.post(`${U}/${cam2}`, { result: "ok" }), await adminB.get(`${U}/${cam2}/people`)]) expect(r.statusCode).toBe(404);
  });
});
