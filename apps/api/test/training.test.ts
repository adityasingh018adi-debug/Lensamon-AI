/** Training photos: consent, collecting, marking, deleting, isolation. */
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Detection } from "../src/ai/check.js";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { jpegSize, pickPeople } from "../src/hygiene/training.js";
import { purgeTenant } from "../src/privacy/retention.js";
import { pruneAiData } from "../src/workers/notifications.js";
import { collectTraining } from "../src/workers/training.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

const T = "/api/tenant/training";
const person = (box: Detection["box"], confidence = 0.9): Detection => ({ label: "person", confidence, box });
const big = person([0.2, 0.2, 0.4, 0.9]);
const noon = new Date("2026-06-10T06:30:00Z"); // 12:00 in India
const after = (min: number) => new Date(noon.getTime() + min * 60_000);
let t: TestCtx, A: Awaited<ReturnType<typeof createTenant>>, B: typeof A, admin: Agent, viewer: Agent, other: Agent, cam: string, camB: string, JPEG: Buffer;
const sys = (q: string, p: unknown[] = []) => t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(q, p)).rows);
const body = (over = {}) => ({ isActive: true, cameraIds: [cam], start: "09:00", end: "23:00", everyMin: 10, staffInformed: true, ...over });
const collect = (at: Date, dets: Detection[] = [big], over: object = {}) => collectTraining({ db: t.db, objects: null, log: { info: () => {}, warn: () => {} }, rtspUrl: "rtsp://gw:8554",
  user: "svc", password: "pw", mainWaitMs: 0, gateway: { enabled: true, getPath: async () => ({ online: true, readerCount: 0 }) } as never, grab: async () => JPEG, detect: async () => dets, ...over }, at);
const samples = () => sys("SELECT id, media_key, hairnet, person_px FROM training_samples WHERE tenant_id = $1 ORDER BY created_at", [A.id]);

beforeAll(async () => {
  JPEG = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=1", "-frames:v", "1", "-f", "mjpeg", "-"]);
  t = await makeApp({ env: { MEDIA_GATEWAY_ENABLED: "true", MEDIAMTX_API_PASSWORD: "x".repeat(32), MEDIA_HOOK_SECRET: "y".repeat(32), MEDIA_TOKEN_SECRET: "z".repeat(32) }, overrides: { detect: async () => [] } });
  A = await createTenant(t.db, "TrnA"); B = await createTenant(t.db, "TrnB");
  const mk = async (x: typeof A) => (await sys("INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, host, port, rtsp_path, status) VALUES ($1, $2, 'Prep', 'rtsp', 'direct', 'c.example.com', 554, '/m', 'online') RETURNING id", [x.id, x.branchId]))[0].id as string;
  cam = await mk(A); camB = await mk(B);
  await sys("INSERT INTO user_camera_grants (tenant_id, user_id, camera_id) VALUES ($1, $2, $3)", [A.id, A.viewerId, cam]);
  admin = await new Agent(t.app).login(A.adminEmail); viewer = await new Agent(t.app).login(A.viewerEmail); other = await new Agent(t.app).login(B.adminEmail);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("training photos", () => {
  it("picks only people big enough, with the head in the picture", () => {
    expect(jpegSize(JPEG)).toEqual({ width: 1280, height: 720 });
    const r = pickPeople([big, person([0.5, 0.5, 0.55, 0.7]), person([0.6, 0, 0.8, 0.9]), person([0.2, 0.2, 0.4, 0.9], 0.3), { ...big, label: "car" }], { width: 1280, height: 720 });
    expect(r.tooSmall).toBe(1);
    expect(r.crops).toHaveLength(1);
    expect(r.crops[0]!.personPx).toBe(504);
  });

  it("collects nothing until an admin confirms staff were told", async () => {
    expect(await collect(noon)).toEqual({ cameras: 0, saved: 0 });
    expect((await admin.put(`${T}/settings`, body({ staffInformed: false }))).json().error.code).toBe("consent_required");
    expect((await admin.put(`${T}/settings`, body({ cameraIds: [] }))).statusCode).toBe(400);
    expect((await admin.put(`${T}/settings`, body({ cameraIds: [camB] }))).statusCode).toBe(404);
    expect((await admin.put(`${T}/settings`, body())).statusCode).toBe(200);
    await sys("UPDATE training_cameras SET next_try_at = $1", [noon]);
  });

  it("collects cut-out people at the chosen times and explains when it cannot", async () => {
    expect(await collect(new Date("2026-06-10T19:00:00Z"))).toEqual({ cameras: 0, saved: 0 }); // 00:30, closed
    expect(await collect(noon)).toEqual({ cameras: 1, saved: 1 });
    expect(await collect(after(5))).toEqual({ cameras: 0, saved: 0 });
    expect(await collect(after(10), [person([0.5, 0.5, 0.55, 0.7])])).toEqual({ cameras: 1, saved: 0 });
    expect((await admin.get(T)).json().cameras[0]).toMatchObject({ chosen: true, last_result: "too_small", photos: 1 });
    expect(await collect(after(20), [big], { grab: async () => { throw new Error("x"); } })).toEqual({ cameras: 1, saved: 0 });
    expect((await admin.get(T)).json().cameras[0].last_result).toBe("no_video");
    // Stopped while the picture was being taken: nothing is kept.
    expect(await collect(after(30), [big], { detect: async () => { await sys("UPDATE training_settings SET is_active = false WHERE tenant_id = $1", [A.id]); return [big]; } })).toEqual({ cameras: 1, saved: 0 });
    await sys("UPDATE training_settings SET is_active = true WHERE tenant_id = $1", [A.id]);
    expect(await collect(after(40), [big, person([0.6, 0.2, 0.8, 0.9])])).toEqual({ cameras: 1, saved: 2 });
  });

  it("lets an admin see, mark and correct photos", async () => {
    const list = (await admin.get(`${T}/samples`)).json().samples;
    expect(list).toHaveLength(3);
    const img = await admin.get(`${T}/samples/${list[0].id}/image`);
    expect(img.headers["content-type"]).toBe("image/jpeg");
    expect(jpegSize(img.rawPayload)!.width).toBeLessThan(400);
    expect((await admin.post(`${T}/samples/${list[0].id}/label`, { hairnet: "yes" })).statusCode).toBe(400);
    expect((await admin.post(`${T}/samples/${list[0].id}/label`, { cap: "yes", hairnet: "yes", mask: "no", gloves: "no", uniform: "no", shoes: "no" })).statusCode).toBe(400);
    expect((await admin.post(`${T}/samples/${list[0].id}/label`, { cap: "no", uniform: "yes", shoes: "not_visible", hairnet: "yes", mask: "no", gloves: "not_visible" })).statusCode).toBe(200);
    expect((await admin.post(`${T}/samples/${list[0].id}/label`, { cap: "yes", uniform: "yes", shoes: "no", hairnet: "no", mask: "no", gloves: "not_visible" })).statusCode).toBe(200);
    expect((await admin.get(T)).json()).toMatchObject({ total: 3, todo: 2, items: { hairnet: { yes: 0, no: 1 }, cap: { yes: 1, no: 0 }, uniform: { yes: 1 }, shoes: { no: 1 }, gloves: { not_visible: 1 } } });
  });

  it("is closed to viewers and other companies, also through the alert photo address", async () => {
    const [s] = await samples();
    const label = { cap: "no", uniform: "yes", shoes: "yes", hairnet: "yes", mask: "yes", gloves: "yes" };
    for (const [who, code] of [[viewer, 403], [other, 404]] as const) {
      expect((await who.get(`${T}/samples/${s.id}/image`)).statusCode).toBe(code);
      expect((await who.post(`${T}/samples/${s.id}/label`, label)).statusCode).toBe(code);
      expect((await who.del(`${T}/samples/${s.id}`)).statusCode).toBe(code);
      expect((await who.get(`/api/tenant/media/${s.media_key}`)).statusCode).toBe(404);
    }
    expect((await viewer.del(T)).statusCode).toBe(403);
    expect((await other.del(T)).json()).toEqual({ deleted: 0 });
    expect((await other.get(T)).json()).toMatchObject({ total: 0, settings: null });
    expect(await samples()).toHaveLength(3);
  });

  it("deletes one, expired and all photos together with their marks", async () => {
    const [a, b] = await samples();
    expect((await admin.del(`${T}/samples/${a.id}`)).statusCode).toBe(200);
    await sys("UPDATE media_objects SET expires_at = now() - interval '1 minute' WHERE key = $1", [b.media_key]);
    await pruneAiData(t.db, 90);
    expect(await samples()).toHaveLength(1);
    expect((await admin.del(T)).json()).toEqual({ deleted: 1 });
    expect((await admin.get(T)).json()).toMatchObject({ total: 0, settings: { is_active: false } });
    expect(await collect(after(60))).toEqual({ cameras: 0, saved: 0 });
    expect((await sys("SELECT 1 FROM media_objects WHERE tenant_id = $1", [A.id]))).toHaveLength(0);
    await t.db.tx(SYSTEM_CONTEXT, (c) => purgeTenant(c, A.id));
    expect(await sys("SELECT 1 FROM training_settings WHERE tenant_id = $1", [A.id])).toHaveLength(0);
  });
});
