/** Morning summary: right numbers, right people, right time, once. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { istDay } from "../src/workers/rollup.js";
import { sendMorningSummaries } from "../src/workers/summary.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

let t: TestCtx, A: Awaited<ReturnType<typeof createTenant>>, B: Awaited<ReturnType<typeof createTenant>>;
let admin: Agent, viewer: Agent, adminB: Agent;
const sys = async (q: string, p: unknown[] = []) => (await t.db.tx(SYSTEM_CONTEXT, (c) => c.query(q, p))).rows;
const U = "/api/tenant/summary", day = istDay(new Date(), -1);
const at = (time: string, offset = 0) => new Date(`${istDay(new Date(), offset)}T${time}:00+05:30`);
const run = (time: string) => sendMorningSummaries(t.db, "https://app.test", { warn: (o) => { throw new Error(JSON.stringify(o)); } }, at(time), 1000);
const got = (user: string, channel = "in_app") => sys("SELECT subject, body FROM notifications WHERE user_id = $1 AND template = 'summary.morning' AND channel = $2 ORDER BY created_at", [user, channel]);

beforeAll(async () => {
  t = await makeApp();
  A = await createTenant(t.db, "SumA"); B = await createTenant(t.db, "SumB");
  const b2 = (await sys("INSERT INTO branches (tenant_id, name) VALUES ($1, 'Secret kitchen') RETURNING id", [A.id]))[0].id;
  const cam = async (b: string, n: string, s: string) => (await sys("INSERT INTO cameras (tenant_id, branch_id, name, protocol, status) VALUES ($1, $2, $3, 'rtsp', $4) RETURNING id", [A.id, b, n, s]))[0].id;
  const c1 = await cam(A.branchId, "Prep table", "online"), c2 = await cam(b2, "Secret camera", "offline");
  await sys("INSERT INTO user_branch_grants (tenant_id, user_id, branch_id) VALUES ($1, $2, $3)", [A.id, A.viewerId, A.branchId]);
  const alert = (c: string, b: string, p: string, st: string, when: Date) => sys(`INSERT INTO alerts (tenant_id, camera_id, branch_id, detection_type, priority, status, title, first_seen_at, last_seen_at, created_at, dedup_key) VALUES ($1, $2, $3, 'person', $4, $5, 'x', $6, $6, $6, $7)`, [A.id, c, b, p, st, when, randomUUID()]);
  // Edges of the India day: 00:00 counts, the minute before and the next midnight do not.
  await alert(c1, A.branchId, "high", "open", at("00:00", -1)); await alert(c1, A.branchId, "medium", "resolved", at("23:59", -1));
  await alert(c1, A.branchId, "low", "resolved", at("23:59", -2)); await alert(c1, A.branchId, "low", "resolved", at("00:00", 0)); await alert(c2, b2, "critical", "open", at("12:00", -1));
  const item = async (b: string, title: string) => (await sys("INSERT INTO hygiene_checklist_items (tenant_id, branch_id, category, title, due_time, days, created_at) VALUES ($1, $2, 'cleaning', $3, '09:00', '{1,2,3,4,5,6,7}', now() - interval '9 days') RETURNING id", [A.id, b, title]))[0].id;
  const entry = (i: string, r: string) => sys("INSERT INTO hygiene_checklist_entries (tenant_id, item_id, day, result, done_by, done_at, note) VALUES ($1, $2, $3, $4, $5, $6, $7)", [A.id, i, day, r, A.adminId, at("09:00", -1), "Note"]);
  await entry(await item(A.branchId, "Floor"), "done"); await item(A.branchId, "Bins"); await entry(await item(b2, "Secret drain"), "problem");
  await sys("INSERT INTO tasks (tenant_id, branch_id, source, title, due_at) VALUES ($1, $2, 'manual', 'Late one', now() - interval '1 hour'), ($1, $3, 'manual', 'Secret task', NULL)", [A.id, A.branchId, b2]);
  admin = await new Agent(t.app).login(A.adminEmail); viewer = await new Agent(t.app).login(A.viewerEmail); adminB = await new Agent(t.app).login(B.adminEmail);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("the numbers", () => {
  it("count yesterday in India time", async () => {
    expect((await admin.get(U)).json()).toMatchObject({ day, alerts: { total: 3, important: 2, unanswered: 2 }, cameras: { total: 2, offline: [{ name: "Secret camera" }] },
      tasks: { open: 2, late: 1, to_check: 0, fixed: 0 }, checks: { score: 33.3, passed: 1, failed: 2, problems: 1, missed: 1 }, topCameras: [{ name: "Prep table", alerts: 2 }, { name: "Secret camera", alerts: 1 }] });
  });
  it("a viewer's summary has only their own locations; another company has nothing", async () => {
    const r = await viewer.get(U);
    expect(r.json()).toMatchObject({ alerts: { total: 2, unanswered: 1, open_now: 1 }, cameras: { total: 1, offline: [] }, tasks: { open: 1, late: 1 }, checks: { score: 50 } });
    expect(r.body).not.toContain("Secret");
    expect((await adminB.get(U)).json()).toMatchObject({ alerts: { total: 0 }, cameras: { total: 0 }, checks: { score: null } });
  });
  it("refuses a wrong or future day", async () => {
    for (const d of ["2026-02-31", "yesterday", istDay(new Date(), 1)]) expect((await admin.get(`${U}?day=${d}`)).statusCode).toBe(400);
  });
});

describe("sending", () => {
  it("goes once to Client Admins at 08:00, not to viewers who did not ask, nor to an empty company", async () => {
    await run("07:59");
    expect(await got(A.adminId)).toEqual([]);
    await Promise.all([run("08:00"), run("08:00")]); await run("08:05");
    expect(await got(A.adminId)).toEqual([{ subject: "Morning summary: 6 things need attention", body: "Checks 33.3%, 1 problem, 1 missed, 3 alerts (2 unanswered), 1 late task, 1 camera offline." }]);
    expect(await got(A.viewerId)).toEqual([]);
    expect(await got(B.adminId)).toEqual([]);
    expect((await admin.get("/api/tenant/notifications")).json().notifications[0].href).toBe("/app/summary");
  });
  it("follows each person's own time, catches up for three hours, and shows them only their own locations", async () => {
    expect((await viewer.get(`${U}/preferences`)).json()).toMatchObject({ at: "off", email: true });
    expect((await viewer.put(`${U}/preferences`, { at: "25:00", email: true })).statusCode).toBe(400);
    expect((await viewer.put(`${U}/preferences`, { at: "13:00", email: true })).statusCode).toBe(200);
    await run("12:59"); await run("16:01");
    expect(await got(A.viewerId)).toEqual([]);
    await run("15:30");
    expect(await got(A.viewerId)).toEqual([{ subject: "Morning summary: 3 things need attention", body: "Checks 50%, 1 missed, 2 alerts (1 unanswered), 1 late task." }]);
  });
  it("does not reach back past midnight, and off means off", async () => {
    await sys("DELETE FROM notifications WHERE tenant_id = $1 AND template = 'summary.morning'", [A.id]);
    await viewer.put(`${U}/preferences`, { at: "23:00", email: true }); await run("01:00");
    expect(await got(A.viewerId)).toEqual([]);
    await viewer.put(`${U}/preferences`, { at: "00:00", email: true }); await run("01:00");
    expect(await got(A.viewerId)).toHaveLength(1);
    await admin.put(`${U}/preferences`, { at: "off", email: true }); await run("08:00");
    expect(await got(A.adminId)).toEqual([]);
  });
  it("emails when the plan has it and the person wants it, with the details", async () => {
    await sys("UPDATE subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE features ? 'email_alerts' LIMIT 1) WHERE tenant_id = $1", [A.id]);
    expect((await admin.post(`${U}/send`)).statusCode).toBe(200);
    const [m] = await got(A.adminId, "email");
    for (const x of ["33.3% passed (1 of 3)", "Secret drain: problem (Secret kitchen)", "Bins: not done", "3 alerts, 2 high or critical, 2 still unanswered", "1 of 2 offline", `https://app.test/app/summary?day=${day}`.replace("https://app.test", "")]) expect(m.body).toContain(x);
    await admin.put(`${U}/preferences`, { at: "08:00", email: false }); await admin.post(`${U}/send`);
    expect(await got(A.adminId, "email")).toHaveLength(1);
    expect((await adminB.post(`${U}/send`)).json().error.code).toBe("summary_empty");
  });
});
