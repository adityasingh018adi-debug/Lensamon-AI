/** Kitchen hygiene: photos, checklist, temperatures, daily report, isolation, reminders. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { istDay } from "../src/workers/rollup.js";
import { captureDue, planPhotos, remindMissedTemperatures, sendDailySummaries, type CaptureDeps } from "../src/workers/hygiene.js";
import { pruneAiData } from "../src/workers/notifications.js";
import { complianceOf, shiftOf, TEMPLATES } from "../src/hygiene/service.js";
import { purgeTenant } from "../src/privacy/retention.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

let t: TestCtx;
let A: Awaited<ReturnType<typeof createTenant>>, B: Awaited<ReturnType<typeof createTenant>>;
let admin: Agent, viewer: Agent, adminB: Agent;
let cam: string, hidden: string, branch2: string;
const ALL = [1, 2, 3, 4, 5, 6, 7];
const H = "/api/tenant/hygiene";
let JPEG: Buffer;
const sys = (q: string, p: unknown[] = []) => t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(q, p)).rows);
const hhmm = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(11, 16);
const today = () => istDay(new Date());

const deps = (over: Partial<CaptureDeps> = {}): CaptureDeps => ({
  db: t.db, objects: null, log: { info: () => {}, warn: () => {} }, rtspUrl: "rtsp://gw:8554", user: "svc", password: "p@ss/word", mainWaitMs: 0,
  gateway: { enabled: true, getPath: async () => ({ online: true, readerCount: 0 }) } as never,
  grab: async () => JPEG, ...over });

beforeAll(async () => {
  JPEG = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=1", "-frames:v", "1", "-f", "mjpeg", "-"]);
  t = await makeApp({ env: { MEDIA_GATEWAY_ENABLED: "true", MEDIAMTX_API_PASSWORD: "x".repeat(32), MEDIA_HOOK_SECRET: "y".repeat(32), MEDIA_TOKEN_SECRET: "z".repeat(32) } });
  A = await createTenant(t.db, "HygA");
  B = await createTenant(t.db, "HygB");
  branch2 = (await sys("INSERT INTO branches (tenant_id, name) VALUES ($1, 'Second kitchen') RETURNING id", [A.id]))[0].id;
  const mk = async (b: string, n: string) => {
    const edge = (await sys("INSERT INTO edge_devices (tenant_id, branch_id, name) VALUES ($1, $2, 'PC') RETURNING id", [A.id, b]))[0].id;
    return (await sys("INSERT INTO cameras (tenant_id, branch_id, name, protocol, status, connection_mode, rtsp_sub_path, edge_device_id) VALUES ($1, $2, $3, 'rtsp', 'online', 'edge', '/s', $4) RETURNING id", [A.id, b, n, edge]))[0].id as string;
  };
  cam = await mk(A.branchId, "Prep table");
  hidden = await mk(branch2, "Hidden cold room");
  await sys("INSERT INTO user_camera_grants (tenant_id, user_id, camera_id) VALUES ($1, $2, $3)", [A.id, A.viewerId, cam]);
  admin = await new Agent(t.app).login(A.adminEmail);
  viewer = await new Agent(t.app).login(A.viewerEmail);
  adminB = await new Agent(t.app).login(B.adminEmail);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("photo checks", () => {
  let photo: string;
  it("an admin asks for a photo, the worker takes it, a person marks it", async () => {
    const r = await admin.post(`${H}/photos`, { cameraId: cam });
    expect(r.statusCode, r.body).toBe(202);
    photo = r.json().photo.id;
    expect((await admin.post(`${H}/photos`, { cameraId: cam })).json().error.code).toBe("photo_pending");
    expect((await admin.post(`${H}/photos/${photo}/review`, { review: "ok" })).statusCode).toBe(409);
    const urls: string[] = [];
    expect(await captureDue(deps({ grab: async (u) => { urls.push(u); return JPEG; } }))).toEqual({ captured: 1, failed: 0 });
    expect(urls).toEqual([`rtsp://svc:p%40ss%2Fword@gw:8554/cam/${cam}/main`]);
    const img = await admin.get(`${H}/photos/${photo}/image`);
    expect(img.headers["content-type"]).toBe("image/jpeg");
    expect(img.rawPayload.equals(JPEG)).toBe(true);

    expect((await admin.post(`${H}/photos/${photo}/review`, { review: "problem", problems: [] })).statusCode).toBe(400);
    expect((await admin.post(`${H}/photos/${photo}/review`, { review: "problem", problems: ["no_hairnet"], note: "Told the cook" })).statusCode).toBe(200);
    const d = (await admin.get(`${H}/day`)).json();
    expect(d.photos[0]).toMatchObject({ id: photo, review: "problem", problems: ["no_hairnet"], reviewed_by: "HygA Admin", has_image: true, source: "manual" });
    expect(d.summary.photos).toMatchObject({ taken: 1, problem: 1, unreviewed: 0 });
    expect(JSON.stringify(d)).not.toContain("media_key");
  });

  it("a camera with no video is recorded as not taken, never as a photo", async () => {
    const id = (await admin.post(`${H}/photos`, { cameraId: hidden })).json().photo.id;
    const bad = deps({ grab: async () => { throw new Error("rtsp://svc:secret@gw timed out"); } });
    for (let i = 0; i < 3; i++) {
      await captureDue(bad);
      await sys("UPDATE hygiene_photos SET next_try_at = now() WHERE id = $1", [id]);
    }
    const p = (await sys("SELECT status, error, media_key, attempts FROM hygiene_photos WHERE id = $1", [id]))[0];
    expect(p).toEqual({ status: "failed", error: "The camera was not sending video.", media_key: null, attempts: 3 });
    expect(await captureDue(deps())).toEqual({ captured: 0, failed: 0 });
  });

  it("falls back to the sub-stream when full quality does not arrive", async () => {
    const id = (await admin.post(`${H}/photos`, { cameraId: cam })).json().photo.id;
    await captureDue(deps({ gateway: { enabled: true, getPath: async () => null } as never }));
    expect((await sys("SELECT status, stream FROM hygiene_photos WHERE id = $1", [id]))[0]).toEqual({ status: "captured", stream: "sub" });
    expect((await sys("SELECT main_wanted_until > now() AS w FROM cameras WHERE id = $1", [cam]))[0].w).toBe(true);
  });

  it("scheduled times: one photo per time, late ones are marked not taken, earlier times are not owed", async () => {
    const day = istDay(new Date(), -1);
    const at = (s: string) => new Date(`${day}T${s}:00+05:30`);
    expect((await admin.put(`${H}/schedules/${cam}`, { times: ["12:00", "09:00", "09:00"], days: ALL })).statusCode).toBe(200);
    await sys("UPDATE hygiene_photo_schedules SET active_from = $2 WHERE camera_id = $1", [cam, at("08:00")]);
    expect(await planPhotos(t.db, at("08:59"))).toBe(0);
    expect(await planPhotos(t.db, at("09:01"))).toBe(1);
    expect(await planPhotos(t.db, at("09:02"))).toBe(0);
    expect(await planPhotos(t.db, at("12:40"))).toBe(1);
    const rows = await sys("SELECT to_char(due_at AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS at, status, error FROM hygiene_photos WHERE camera_id = $1 AND source = 'scheduled' ORDER BY due_at", [cam]);
    expect(rows).toEqual([{ at: "09:00", status: "pending", error: null }, { at: "12:00", status: "failed", error: "Lensmon was not running at this time." }]);
    // Changing the times now does not create photos for hours already gone.
    await admin.put(`${H}/schedules/${cam}`, { times: ["09:00", "12:00", "15:00"], days: ALL });
    expect(await planPhotos(t.db, at("16:00"))).toBe(0);
    await sys("DELETE FROM hygiene_photos WHERE source = 'scheduled'");
    expect((await admin.del(`${H}/schedules/${cam}`)).statusCode).toBe(200);
  });

  it("no scheduled photos for a suspended subscription", async () => {
    await admin.put(`${H}/schedules/${cam}`, { times: ["09:00"], days: ALL });
    await sys("UPDATE hygiene_photo_schedules SET active_from = now() - interval '3 days' WHERE camera_id = $1", [cam]);
    await sys("UPDATE subscriptions SET status = 'suspended' WHERE tenant_id = $1", [A.id]);
    expect(await planPhotos(t.db)).toBe(0);
    await sys("UPDATE subscriptions SET status = 'active' WHERE tenant_id = $1", [A.id]);
    await admin.del(`${H}/schedules/${cam}`);
  });
});

describe("all cameras in one press, and photo deletion", () => {
  it("takes one photo from every chosen camera", async () => {
    expect((await admin.post(`${H}/photos/all`)).json().error.code).toBe("no_photo_cameras");
    await admin.put(`${H}/schedules`, { cameraIds: [cam, hidden], times: ["09:00"], days: ALL });
    await sys("UPDATE hygiene_photos SET status = 'failed' WHERE status = 'pending'");
    expect((await admin.post(`${H}/photos/all`, { branchId: B.branchId })).statusCode).toBe(404);
    const r = await admin.post(`${H}/photos/all`);
    expect(r.statusCode, r.body).toBe(202);
    expect(r.json().ids.length).toBe(2);
    expect((await admin.post(`${H}/photos/all`)).json().error.code).toBe("photo_pending");
    expect(await captureDue(deps())).toEqual({ captured: 2, failed: 0 });
    expect((await viewer.post(`${H}/photos/all`)).statusCode).toBe(403);
    expect((await adminB.post(`${H}/photos/all`)).json().error.code).toBe("no_photo_cameras");
  });

  it("photos go after 24 hours by default, results stay, alert snapshots are not touched", async () => {
    const ph = (await admin.get(`${H}/day`)).json().photos.find((x: { status: string }) => x.status === "captured");
    await admin.post(`${H}/photos/${ph.id}/review`, { review: "ok" });
    const hours = async () => (await sys("SELECT round(extract(epoch FROM m.expires_at - m.created_at) / 3600)::int AS h FROM media_objects m JOIN hygiene_photos p ON p.media_key = m.key WHERE p.id = $1", [ph.id]))[0]?.h;
    expect(await hours()).toBe(24);
    await sys("INSERT INTO media_objects (key, tenant_id, camera_id, kind, content_type, data, bytes, expires_at) VALUES ('snapshots/' || gen_random_uuid() || '.jpg', $1, $2, 'snapshot', 'image/jpeg', 'x', 1, now() + interval '30 days')", [A.id, cam]);
    expect((await viewer.put(`${H}/settings`, { photoDays: 7 })).statusCode).toBe(403);
    expect((await admin.put(`${H}/settings`, { photoDays: 0 })).statusCode).toBe(400);
    expect((await admin.put(`${H}/settings`, { photoDays: 7 })).statusCode).toBe(200);
    expect(await hours()).toBe(168);
    await admin.put(`${H}/settings`, { photoDays: 1 });
    expect(await hours()).toBe(24);
    expect((await sys("SELECT count(*)::int AS n FROM media_objects WHERE tenant_id = $1 AND expires_at > now() + interval '29 days'", [A.id]))[0].n).toBe(1);
    await sys("UPDATE media_objects SET expires_at = now() - interval '1 second' FROM hygiene_photos p WHERE p.media_key = key AND p.id = $1", [ph.id]);
    expect((await admin.get(`${H}/photos/${ph.id}/image`)).statusCode).toBe(404);
    await pruneAiData(t.db, 90);
    expect(await hours()).toBeUndefined();
    expect((await admin.get(`${H}/day`)).json().photos.find((x: { id: string }) => x.id === ph.id)).toMatchObject({ review: "ok", has_image: false });
    await sys("DELETE FROM hygiene_photo_schedules WHERE tenant_id = $1", [A.id]);
  });
});

describe("checklist", () => {
  const add = async (over: object = {}) => (await admin.post(`${H}/checklist-items`, { branchId: A.branchId, category: "cleaning", title: "Clean floor", dueTime: "00:01", days: ALL, ...over }));
  it("done, problem with a note, photo rules, and missed", async () => {
    const id = (await add({ photoRequired: true })).json().id;
    const url = `${H}/checklist-items/${id}/entry`;
    expect((await admin.post(url, { result: "done" })).json().error.code).toBe("photo_required");
    expect((await admin.post(url, { result: "problem" })).statusCode).toBe(400);
    expect((await admin.post(url, { result: "done", photoJpeg: Buffer.from("<script>alert(1)</script>").toString("base64") })).json().error.code).toBe("bad_photo");
    expect((await admin.post(url, { result: "done", photoJpeg: "A".repeat(2_100_004) })).statusCode).toBe(400);
    const ok = await admin.post(url, { result: "done", photoJpeg: JPEG.toString("base64") });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await admin.get(`${H}/checklist-entries/${ok.json().id}/image`)).rawPayload.equals(JPEG)).toBe(true);
    // Corrected later on the same day: one entry, and both versions in the activity log.
    expect((await admin.post(url, { result: "problem", note: "Drain blocked" })).statusCode).toBe(200);
    const row = (await admin.get(`${H}/day`)).json().checklist.find((x: { id: string }) => x.id === id);
    expect(row).toMatchObject({ status: "problem", note: "Drain blocked", done_by: "HygA Admin", has_photo: true });
    expect((await sys("SELECT count(*)::int AS n FROM audit_logs WHERE target_id = $1 AND action IN ('hygiene.check_recorded', 'hygiene.check_changed')", [id]))[0].n).toBe(2);
    expect((await admin.post(url, { result: "done", day: istDay(new Date(), -3) })).json().error.code).toBe("day_closed");
    expect((await admin.post(url, { result: "done", day: "2026-02-31" })).statusCode).toBe(400);
  });

  it("editing or removing a task does not change past days", async () => {
    const id = (await add({ title: "Old title" })).json().id;
    await sys("UPDATE hygiene_checklist_items SET created_at = now() - interval '5 days' WHERE id = $1", [id]);
    const y = istDay(new Date(), -2);
    const titles = async (d: string) => (await admin.get(`${H}/day?day=${d}`)).json().checklist.map((x: { title: string; status: string }) => `${x.title}:${x.status}`);
    expect(await titles(y)).toEqual(["Old title:missed"]);
    const next = (await admin.put(`${H}/checklist-items/${id}`, { branchId: A.branchId, category: "closing", title: "New title", dueTime: "00:01", days: ALL })).json().id;
    expect(await titles(y)).toEqual(["Old title:missed"]);
    expect((await admin.del(`${H}/checklist-items/${next}`)).statusCode).toBe(200);
    expect(await titles(y)).toEqual(["Old title:missed"]);
    expect((await admin.del(`${H}/checklist-items/${next}`)).statusCode).toBe(404);
  });

  it("starter list is added once per branch", async () => {
    const r = await admin.post(`${H}/starter`, { branchId: branch2 });
    expect(r.statusCode, r.body).toBe(201);
    expect((await admin.post(`${H}/starter`, { branchId: branch2 })).json().error.code).toBe("already_set_up");
    const s = (await admin.get(`${H}/setup`)).json();
    expect(s.items.filter((x: { branch_id: string }) => x.branch_id === branch2).length).toBe(r.json().items);
    expect(s.points.find((x: { name: string }) => x.name === "Main freezer")).toMatchObject({ max_c: -18, min_c: null, times: ["09:00", "13:00", "18:00", "22:00"] });
    // Replacing leaves one fresh list, not two.
    expect((await admin.post(`${H}/starter`, { branchId: branch2, replace: true })).statusCode).toBe(201);
    const s2 = (await admin.get(`${H}/setup`)).json();
    expect(s2.items.filter((x: { branch_id: string }) => x.branch_id === branch2).length).toBe(s2.starter.items);
    expect(s2.points.filter((x: { branch_id: string }) => x.branch_id === branch2).length).toBe(s2.starter.points);
    expect((await adminB.post(`${H}/starter`, { branchId: branch2, replace: true })).statusCode).toBe(404);
  });

  it("extra lists are added without removing or doubling anything", async () => {
    const count = async () => { const s = (await admin.get(`${H}/setup`)).json(); return [s.items, s.points].map((l: { branch_id: string }[]) => l.filter((x) => x.branch_id === branch2).length); };
    const before = await count(), pack = (await admin.get(`${H}/setup`)).json().packs.find((p: { id: string }) => p.id === "hotel");
    const r = await admin.post(`${H}/packs`, { branchId: branch2, pack: "hotel" });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toEqual({ items: pack.items.length, points: pack.points.length });
    expect(await count()).toEqual([before[0]! + pack.items.length, before[1]! + pack.points.length]);
    expect((await admin.post(`${H}/packs`, { branchId: branch2, pack: "hotel" })).json()).toEqual({ items: 0, points: 0 });
    expect((await admin.post(`${H}/packs`, { branchId: branch2, pack: "kitchen_more" })).statusCode).toBe(201);
    expect((await admin.post(`${H}/packs`, { branchId: branch2, pack: "nope" })).statusCode).toBe(400);
    expect((await adminB.post(`${H}/packs`, { branchId: branch2, pack: "hotel" })).statusCode).toBe(404);
  });

  it("sets the same photo times on several cameras, all or none", async () => {
    const times = (await admin.get(`${H}/setup`)).json().starter.photoTimes;
    const n = async () => (await sys("SELECT count(*)::int AS n FROM hygiene_photo_schedules WHERE tenant_id = $1", [A.id]))[0].n;
    expect((await adminB.put(`${H}/schedules`, { cameraIds: [cam], times, days: ALL })).statusCode).toBe(404);
    expect((await admin.put(`${H}/schedules`, { cameraIds: [cam, B.branchId], times, days: ALL })).statusCode).toBe(404);
    expect(await n()).toBe(0);
    expect((await admin.put(`${H}/schedules`, { cameraIds: [cam, hidden], times, days: ALL })).json()).toEqual({ cameras: 2 });
    expect(await n()).toBe(2);
    await sys("DELETE FROM hygiene_photo_schedules WHERE tenant_id = $1", [A.id]);
  });
});

describe("compliance score", () => {
  it("counts only finished checks, and gives no score when there is nothing to score", () => {
    const day = (checklist: string[], temps: string[], photos: (string | null)[]) => ({ day: "2026-12-01", data: {
      checklist: checklist.map((status) => ({ status, branch: "A", title: "Floor", due: "09:00" })), temperatures: temps.map((status) => ({ status, branch: "B", name: "Fridge", slot: "15:00" })),
      photos: photos.map((review) => ({ review, branch: "A", camera: "Cam", due_at: "2026-12-01T20:00:00Z" })) } }) as unknown as Parameters<typeof complianceOf>[0][number];
    expect(complianceOf([day(["pending"], ["pending"], [null])])).toMatchObject({ score: null, passed: 0, failed: 0, trend: [{ score: null }] });
    const r = complianceOf([day(["done", "done", "missed", "pending"], ["ok", "breach"], ["ok", "problem", null])]);
    expect(r).toMatchObject({ passed: 4, failed: 3, score: 57.1, topFailures: [{ name: "Floor", count: 1 }, { name: "Fridge temperature", count: 1 }, { name: "Cam photo", count: 1 }] });
    expect(r.branches).toMatchObject([{ name: "B", passed: 1, failed: 1, score: 50 }, { name: "A", passed: 3, failed: 2, score: 60 }]);
    // 20:00 UTC is 01:30 in India: the night shift that began the evening before.
    expect(r.shifts).toEqual([{ name: "Morning", passed: 2, failed: 1, score: 66.7 }, { name: "Evening", passed: 1, failed: 1, score: 50 }, { name: "Night", passed: 1, failed: 1, score: 50 }]);
    expect(r.branches[1]!.shifts.map((s) => s.score)).toEqual([66.7, null, 50]);
  });
  it("finds the shift of a time, also past midnight", () => {
    const s = [{ name: "Day", start: "09:00" }, { name: "Late", start: "18:00" }];
    expect(["08:59", "09:00", "17:59", "18:00", "23:59", "00:00"].map((t) => shiftOf(t, s).name)).toEqual(["Late", "Day", "Day", "Late", "Late", "Late"]);
  });
  it("shifts: only managers set them, for their own company", async () => {
    const shifts = [{ name: "Late", start: "18:00" }, { name: "Day", start: "09:00" }];
    expect((await viewer.put(`${H}/shifts`, { shifts })).statusCode).toBe(403);
    for (const bad of [[], [{ name: "A", start: "9:00" }], [{ name: "A", start: "09:00" }, { name: "a", start: "10:00" }], [{ name: "A", start: "09:00" }, { name: "B", start: "09:00" }]]) {
      expect((await admin.put(`${H}/shifts`, { shifts: bad })).statusCode).toBe(400);
    }
    const keep = (await admin.get(`${H}/setup`)).json().photoRetentionDays;
    expect((await admin.put(`${H}/shifts`, { shifts })).json().shifts.map((x: { name: string }) => x.name)).toEqual(["Day", "Late"]);
    expect((await admin.get(`${H}/setup`)).json().photoRetentionDays).toBe(keep);
    expect((await admin.get(`${H}/compliance`)).json().hours).toEqual([{ name: "Day", start: "09:00", end: "18:00" }, { name: "Late", start: "18:00", end: "09:00" }]);
    expect((await adminB.get(`${H}/compliance`)).json().shifts.map((x: { name: string }) => x.name)).toEqual(["Morning", "Evening", "Night"]);
  });
  it("month view covers the calendar month up to today, and exports", async () => {
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10), month = today.slice(0, 7);
    const r = (await admin.get(`${H}/compliance?month=${month}`)).json();
    expect([r.trend[0].day, r.trend.at(-1).day, r.trend.length]).toEqual([`${month}-01`, today, Number(today.slice(8))]);
    const feb = (await admin.get(`${H}/compliance?month=2024-02`)).json();
    expect([feb.trend.at(-1).day, feb.period, feb.previous, feb.score]).toEqual(["2024-02-29", "February 2024", "January 2024", null]);
    expect((await admin.get(`${H}/compliance?month=2099-01`)).statusCode).toBe(400);
    expect((await admin.get(`${H}/compliance?month=2026-13`)).statusCode).toBe(400);
    for (const [format, magic] of [["pdf", "%PDF"], ["xlsx", "PK"]] as const) {
      const f = await admin.get(`${H}/compliance/report?format=${format}&days=7`);
      expect(f.statusCode).toBe(200);
      expect(f.rawPayload.subarray(0, magic.length).toString()).toBe(magic);
    }
    expect((await adminB.get(`${H}/compliance/report?branchId=${A.branchId}`)).statusCode).toBe(404);
  });
  it("every template can be applied, and is remembered on the location", async () => {
    for (const [id, tpl] of Object.entries(TEMPLATES)) {
      const r = await admin.post(`${H}/starter`, { branchId: branch2, replace: true, template: id });
      expect(r.statusCode, r.body).toBe(201);
      expect(r.json()).toEqual({ items: tpl.items.length, points: tpl.points.length });
      expect(new Set([...tpl.items.map((i) => i.title), ...tpl.points.map((p) => p.name)]).size).toBe(tpl.items.length + tpl.points.length);
      expect((await admin.get(`${H}/setup`)).json().branches.find((b: { id: string }) => b.id === branch2).industry).toBe(id);
    }
    expect((await admin.post(`${H}/starter`, { branchId: branch2, replace: true, template: "bar" })).statusCode).toBe(400);
    expect((await viewer.post(`${H}/starter`, { branchId: branch2, replace: true, template: "cafe" })).statusCode).toBe(403);
  });
  it("stays inside the company", async () => {
    const r = await admin.get(`${H}/compliance?days=7`);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().trend).toHaveLength(7);
    expect((await adminB.get(`${H}/compliance`)).json()).toMatchObject({ score: null, passed: 0, failed: 0 });
    expect((await adminB.get(`${H}/compliance?branchId=${A.branchId}`)).statusCode).toBe(404);
    expect((await admin.get(`${H}/compliance?days=365`)).statusCode).toBe(400);
  });
});

describe("temperature log", () => {
  let point: string;
  it("in limit, outside limit needs an action and tells the right people", async () => {
    const slot = hhmm(new Date());
    expect((await admin.post(`${H}/temperature-points`, { branchId: A.branchId, name: "Fridge 1", kind: "fridge", minC: null, maxC: null, times: [] })).statusCode).toBe(400);
    expect((await admin.post(`${H}/temperature-points`, { branchId: A.branchId, name: "Fridge 1", kind: "fridge", minC: 9, maxC: 5, times: [] })).statusCode).toBe(400);
    const made = await admin.post(`${H}/temperature-points`, { branchId: A.branchId, name: "Fridge 1", kind: "fridge", minC: 0, maxC: 5, times: [slot] });
    expect(made.statusCode, made.body).toBe(201);
    point = made.json().id;
    await sys("UPDATE hygiene_temperature_points SET created_at = now() - interval '4 hours' WHERE id = $1", [point]);
    const url = `${H}/temperature-points/${point}/readings`;
    expect((await admin.post(url, { valueC: 4.04 })).json()).toMatchObject({ breach: false, slot });
    expect((await admin.post(url, { valueC: 5 })).json()).toMatchObject({ breach: false, slot: null });
    const no = await admin.post(url, { valueC: 9.5 });
    expect(no.statusCode).toBe(400);
    expect(no.json().error.code).toBe("action_required");
    expect((await admin.post(url, { valueC: 9.5, note: "Moved food to fridge 2" })).json()).toMatchObject({ breach: true });
    const n = await sys("SELECT channel, user_id, subject, status FROM notifications WHERE tenant_id = $1 AND template = 'hygiene.temperature_breach'", [A.id]);
    expect(n.filter((x) => x.channel === "in_app")).toEqual([{ channel: "in_app", user_id: A.adminId, subject: "Temperature outside limit: Fridge 1 9.5 °C", status: "sent" }]);
    const temps = (await admin.get(`${H}/day`)).json().temperatures.filter((x: { point_id: string }) => x.point_id === point);
    expect(temps.map((x: { value_c: number; status: string }) => [x.value_c, x.status])).toEqual([[4, "ok"], [5, "ok"], [9.5, "breach"]]);
  });

  it("readings cannot be changed, even in the database, by the app", async () => {
    await expect(sys("UPDATE hygiene_temperature_logs SET value_c = 1")).rejects.toThrow(/permission denied/);
  });

  it("an overdue reading reminds once", async () => {
    const p = (await admin.post(`${H}/temperature-points`, { branchId: A.branchId, name: "Freezer X", kind: "freezer", minC: null, maxC: -18, times: [hhmm(new Date(Date.now() - 60 * 60_000))] })).json().id;
    const count = async () => (await sys("SELECT count(*)::int AS n FROM notifications WHERE tenant_id = $1 AND subject = 'Temperature not recorded: Freezer X'", [A.id]))[0].n;
    await remindMissedTemperatures(t.db);
    expect(await count()).toBe(0); // the point did not exist at that time
    await sys("UPDATE hygiene_temperature_points SET created_at = now() - interval '4 hours' WHERE id = $1", [p]);
    await remindMissedTemperatures(t.db);
    await remindMissedTemperatures(t.db);
    expect(await count()).toBe(1);
  });
});

describe("daily report and summary", () => {
  it("PDF with photos and Excel", async () => {
    const pdf = await admin.get(`${H}/report?format=pdf`);
    expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.rawPayload.includes(Buffer.from("/DCTDecode"))).toBe(true);
    expect((await admin.get(`${H}/report?format=xlsx`)).rawPayload.subarray(0, 2).toString()).toBe("PK");
    expect((await admin.get(`${H}/report?day=2999-01-01`)).statusCode).toBe(400);
  });
  it("one morning message to admins, after 7 am India time", async () => {
    await sys("UPDATE hygiene_checklist_items SET created_at = now() - interval '9 days' WHERE tenant_id = $1", [A.id]);
    const n = () => sys("SELECT user_id FROM notifications WHERE tenant_id = $1 AND template = 'hygiene.daily_report'", [A.id]);
    await sendDailySummaries(t.db, new Date(`${today()}T06:30:00+05:30`));
    expect((await n()).length).toBe(0);
    await sendDailySummaries(t.db, new Date(`${today()}T07:05:00+05:30`));
    await sendDailySummaries(t.db, new Date(`${today()}T07:06:00+05:30`));
    expect(await n()).toEqual([{ user_id: A.adminId }]);
  });
});

describe("who can see and do what", () => {
  it("a viewer sees only granted cameras and their branches, and records only when allowed", async () => {
    const d = await viewer.get(`${H}/day`);
    expect(d.statusCode).toBe(200);
    expect(d.body).not.toContain("Hidden cold room");
    expect(d.body).not.toContain("Second kitchen");
    expect(d.json()).toMatchObject({ canRecord: false, canManage: false });
    expect((await viewer.get(`${H}/day?branchId=${branch2}`)).statusCode).toBe(404);
    expect((await viewer.get(`${H}/setup`)).statusCode).toBe(403);
    const ph = (await sys("SELECT id FROM hygiene_photos WHERE camera_id = $1 AND status = 'captured' LIMIT 1", [cam]))[0].id;
    expect((await viewer.post(`${H}/photos/${ph}/review`, { review: "ok" })).statusCode).toBe(403);

    expect((await admin.patch(`/api/tenant/users/${A.viewerId}`, { extraPermissions: ["hygiene.record"] })).statusCode).toBe(200);
    const v2 = await new Agent(t.app).login(A.viewerEmail);
    expect((await v2.post(`${H}/photos/${ph}/review`, { review: "ok" })).statusCode).toBe(200);
    expect((await v2.post(`${H}/photos`, { cameraId: hidden })).statusCode).toBe(404);
    const other = (await sys("SELECT id FROM hygiene_checklist_items WHERE branch_id = $1 LIMIT 1", [branch2]))[0].id;
    expect((await v2.post(`${H}/checklist-items/${other}/entry`, { result: "done" })).statusCode).toBeGreaterThanOrEqual(400);
    const op = (await sys("SELECT id FROM hygiene_temperature_points WHERE branch_id = $1 LIMIT 1", [branch2]))[0].id;
    expect((await v2.post(`${H}/temperature-points/${op}/readings`, { valueC: 1 })).statusCode).toBe(404);
    expect((await v2.put(`${H}/schedules/${cam}`, { times: ["09:00"], days: ALL })).statusCode).toBe(403);
  });

  it("another company can see and change nothing", async () => {
    const one = async (q: string) => (await sys(`${q} LIMIT 1`, [A.id]))[0].id as string;
    const photo = await one("SELECT id FROM hygiene_photos WHERE tenant_id = $1 AND status = 'captured'");
    const entry = await one("SELECT id FROM hygiene_checklist_entries WHERE tenant_id = $1");
    const item = await one("SELECT id FROM hygiene_checklist_items WHERE tenant_id = $1 AND deleted_at IS NULL");
    const point = await one("SELECT id FROM hygiene_temperature_points WHERE tenant_id = $1 AND deleted_at IS NULL");
    const body = { branchId: B.branchId, category: "waste", title: "Mine now", dueTime: "10:00", days: ALL };
    for (const r of [
      await adminB.get(`${H}/photos/${photo}/image`), await adminB.get(`${H}/checklist-entries/${entry}/image`), await adminB.get(`${H}/day?branchId=${A.branchId}`),
      await adminB.get(`${H}/report?branchId=${A.branchId}`), await adminB.post(`${H}/photos`, { cameraId: cam }), await adminB.post(`${H}/photos/${photo}/review`, { review: "ok" }),
      await adminB.post(`${H}/checklist-items/${item}/entry`, { result: "done" }), await adminB.post(`${H}/temperature-points/${point}/readings`, { valueC: 3 }),
      await adminB.put(`${H}/schedules/${cam}`, { times: ["09:00"], days: ALL }), await adminB.put(`${H}/checklist-items/${item}`, body), await adminB.del(`${H}/checklist-items/${item}`),
      await adminB.del(`${H}/temperature-points/${point}`), await adminB.post(`${H}/checklist-items`, { ...body, branchId: A.branchId }), await adminB.post(`${H}/starter`, { branchId: A.branchId }),
    ]) expect(r.statusCode).toBe(404);
    const d = (await adminB.get(`${H}/day`)).json();
    expect([d.photos, d.checklist, d.temperatures, d.points]).toEqual([[], [], [], []]);
    expect(d.isSetUp).toBe(false);
  });

  it("a company purge removes everything", async () => {
    await t.db.tx(SYSTEM_CONTEXT, (c) => purgeTenant(c, A.id));
    for (const tb of ["hygiene_photos", "hygiene_photo_schedules", "hygiene_checklist_items", "hygiene_checklist_entries", "hygiene_temperature_points", "hygiene_temperature_logs", "media_objects"]) {
      expect((await sys(`SELECT count(*)::int AS n FROM ${tb} WHERE tenant_id = $1`, [A.id]))[0].n, tb).toBe(0);
    }
  });
});
