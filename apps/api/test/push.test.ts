/** Phone alerts: the encryption standard's own example, devices, and delivery. No push service is contacted. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, randomUUID, verify } from "node:crypto";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { deliverPushes, pushKeys } from "../src/push/service.js";
import { encryptPush, isPushEndpoint, newPushKeys, sendPush, vapidHeader, type PushResult, type PushSend } from "../src/push/webpush.js";
import { CredentialVault } from "../src/security/credentials.js";
import { rotateEncryptionKey } from "../src/security/rotate.js";
import { purgeTenant } from "../src/privacy/retention.js";
import { Agent, createTenant, makeApp, PASSWORD, type TestCtx } from "./helpers.js";

const K1 = `1:${Buffer.alloc(32, 7).toString("base64")}`;
const vault = new CredentialVault(K1), log = { warn: () => {} };
let t: TestCtx, A: Awaited<ReturnType<typeof createTenant>>, B: Awaited<ReturnType<typeof createTenant>>;
let admin: Agent, adminB: Agent;
const sys = async (q: string, p: unknown[] = []) => (await t.db.tx(SYSTEM_CONTEXT, (c) => c.query(q, p))).rows;

/** A browser: its own key pair, and it can read what was encrypted for it. */
function browser() {
  const e = createECDH("prime256v1"), auth = randomBytes(16);
  e.generateKeys();
  const body = { endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: e.getPublicKey().toString("base64url"), auth: auth.toString("base64url"), label: "Chrome on Android" };
  const open = (m: Buffer) => {
    const h = (ikm: Uint8Array, s: Uint8Array, i: Uint8Array | string, n: number) => Buffer.from(hkdfSync("sha256", ikm, s, i, n));
    const salt = m.subarray(0, 16), their = m.subarray(21, 86);
    const ikm = h(e.computeSecret(their), auth, Buffer.concat([Buffer.from("WebPush: info\0"), e.getPublicKey(), their]), 32);
    const d = createDecipheriv("aes-128-gcm", h(ikm, salt, "Content-Encoding: aes128gcm\0", 16), h(ikm, salt, "Content-Encoding: nonce\0", 12));
    d.setAuthTag(m.subarray(-16));
    const text = Buffer.concat([d.update(m.subarray(86, -16)), d.final()]);
    return text.subarray(0, -1).toString("utf8");
  };
  return { body, open };
}
/** Records what would be sent, and answers as told. */
const recorder = (answer: () => PushResult = () => "sent") => {
  const seen: { endpoint: string; msg: { title: string; body: string; url: string; tag: string } }[] = [];
  const send: PushSend = async (x, payload) => { const result = answer(); seen.push({ endpoint: x.endpoint, msg: JSON.parse(payload) }); return { result, detail: result }; };
  return { seen, send, run: () => deliverPushes(t.db, vault, "https://app.test", log, send) };
};
const note = (userId: string, tenantId: string, template = "hygiene.temperature_breach", subject = "Fridge 9 °C", extra: { alert?: string; age?: string } = {}) => sys(
  `INSERT INTO notifications (tenant_id, user_id, alert_id, channel, template, subject, body, status, sent_at, created_at) VALUES ($1, $2, $3, 'in_app', $4, $5, 'Body', 'sent', now(), now() - $6::interval) RETURNING id`,
  [tenantId, userId, extra.alert ?? null, template, subject, extra.age ?? "0"]).then((r) => r[0].id as string);

beforeAll(async () => {
  t = await makeApp();
  A = await createTenant(t.db, "PushA"); B = await createTenant(t.db, "PushB");
  admin = await new Agent(t.app).login(A.adminEmail); adminB = await new Agent(t.app).login(B.adminEmail);
});
// Other test files make notifications in the same database; only this file's own are looked at.
beforeEach(async () => { await sys("UPDATE notifications SET push_next_at = NULL WHERE push_next_at IS NOT NULL"); await sys("DELETE FROM push_subscriptions WHERE tenant_id = ANY($1::uuid[])", [[A.id, B.id]]); });
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe("encryption and signing", () => {
  it("gives exactly the message in the standard's example (RFC 8291, appendix A)", () => {
    expect(encryptPush("When I grow up, I want to be a watermelon",
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg",
      { privateKey: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", salt: "DGv6ra1nlYgDCS1FRnbzlw" }).toString("base64url"))
      .toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
  });
  it("only the browser it was made for can read it", () => {
    const b = browser(), m = encryptPush("Fridge 9 °C", b.body.p256dh, b.body.auth);
    expect(b.open(m)).toBe("Fridge 9 °C");
    expect(() => browser().open(m)).toThrow();
  });
  it("signs for the push service's address only, for at most 24 hours", () => {
    const keys = newPushKeys(), now = Date.now(), [, jwt] = /^vapid t=([^,]+), k=/.exec(vapidHeader("https://web.push.apple.com/abc", keys, "https://app.test", now))!;
    const [h, p, s] = jwt!.split("."), claims = JSON.parse(Buffer.from(p!, "base64url").toString());
    expect(claims).toEqual({ aud: "https://web.push.apple.com", sub: "https://app.test", exp: Math.floor(now / 1000) + 12 * 3600 });
    const pub = Buffer.from(keys.publicKey, "base64url");
    const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s!, "base64url"))).toBe(true);
  });
  it("sends only to the browser makers' push services", async () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-pn1p.notify.windows.com/w/?token=x"]) expect(isPushEndpoint(ok)).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.test/x", "https://evil.test/fcm.googleapis.com", "https://127.0.0.1/x", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "https://push.apple.com.evil.test", "nonsense"]) expect(isPushEndpoint(bad)).toBe(false);
    const b = browser().body;
    expect(await sendPush({ endpoint: "https://127.0.0.1/x", p256dh: b.p256dh, auth: b.auth }, "x", { keys: newPushKeys(), subject: "https://app.test", urgent: false })).toEqual({ result: "gone" });
  });
});

describe("server key", () => {
  it("is made once, stored encrypted, and moves to a new encryption key", async () => {
    const [k, again] = await Promise.all([pushKeys(t.db, vault), pushKeys(t.db, vault)]);
    expect(again).toEqual(k);
    const row = (await sys("SELECT * FROM push_server_key"))[0];
    expect(row.ciphertext.toString("utf8")).not.toContain(k.privateKey);
    const res = await admin.get("/api/tenant/push");
    expect(res.json().publicKey).toBe(k.publicKey);
    expect(res.body).not.toContain(k.privateKey);
    // No tenant can read it, whatever a query asks for.
    expect((await t.db.tx({ tenantId: A.id, userId: A.adminId, isPlatformAdmin: false }, (c) => c.query("SELECT * FROM push_server_key"))).rows).toEqual([]);
    const both = new CredentialVault(`${K1},2:${Buffer.alloc(32, 9).toString("base64")}`);
    // Only the push key is checked here: a full rotation would also move other tests' secrets.
    expect(await rotateEncryptionKey(t.db, both, { dryRun: true })).toMatchObject({ pushKey: 1 });
  });
});

describe("devices", () => {
  it("turns on, lists without the secret address, and turns off; refuses other addresses and broken keys", async () => {
    const b = browser().body;
    expect((await admin.post("/api/tenant/push/devices", { ...b, endpoint: "https://10.0.0.5/x" })).json().error.code).toBe("bad_push_address");
    expect((await admin.post("/api/tenant/push/devices", { ...b, p256dh: Buffer.alloc(65, 4).toString("base64url") })).json().error.code).toBe("bad_push_address");
    const id = (await admin.post("/api/tenant/push/devices", b)).json().id;
    expect((await admin.post("/api/tenant/push/devices", b)).json().id).toBe(id);
    const list = await admin.get("/api/tenant/push");
    expect(list.json().devices).toMatchObject([{ id, label: "Chrome on Android" }]);
    for (const secret of [b.endpoint, b.p256dh, b.auth]) expect(list.body).not.toContain(secret);
    expect((await adminB.del(`/api/tenant/push/devices/${id}`)).statusCode).toBe(404);
    expect((await admin.del(`/api/tenant/push/devices/${id}`)).statusCode).toBe(200);
    expect((await admin.get("/api/tenant/push")).json().devices).toEqual([]);
  });
  it("a shared phone belongs to whoever signed in last, also across companies; knowing the address alone is not enough", async () => {
    const b = browser().body;
    await admin.post("/api/tenant/push/devices", b);
    const thief = await adminB.post("/api/tenant/push/devices", { ...b, auth: randomBytes(16).toString("base64url") });
    expect(thief.statusCode).toBe(409);
    expect((await admin.get("/api/tenant/push")).json().devices).toHaveLength(1);
    expect((await adminB.post("/api/tenant/push/devices", b)).statusCode).toBe(200);
    expect((await admin.get("/api/tenant/push")).json().devices).toEqual([]);
  });
  it("signing out stops this phone; running out by idleness does not; a password change stops the others", async () => {
    const phone = await new Agent(t.app).login(A.adminEmail), laptop = await new Agent(t.app).login(A.adminEmail);
    const p = browser().body, l = browser().body;
    await phone.post("/api/tenant/push/devices", p); await laptop.post("/api/tenant/push/devices", l);
    const count = async () => (await sys("SELECT endpoint FROM push_subscriptions WHERE user_id = $1", [A.adminId])).map((r) => r.endpoint);
    await sys("UPDATE user_sessions SET last_seen_at = now() - interval '30 days' WHERE id = (SELECT session_id FROM push_subscriptions WHERE endpoint = $1)", [p.endpoint]);
    expect((await phone.get("/api/tenant/push")).statusCode).toBe(401);
    expect(await count()).toHaveLength(2);
    expect((await laptop.post("/api/auth/change-password", { currentPassword: PASSWORD, newPassword: `${PASSWORD}-new1` })).statusCode).toBe(200);
    expect(await count()).toEqual([l.endpoint]);
    await laptop.post("/api/auth/logout");
    expect(await count()).toEqual([]);
    admin = await new Agent(t.app).login(A.adminEmail, `${PASSWORD}-new1`);
  });
});

describe("delivery", () => {
  it("sends each notification once, to that person's devices only, with a link into the app", async () => {
    const mine = browser().body, theirs = browser().body;
    await admin.post("/api/tenant/push/devices", mine); await adminB.post("/api/tenant/push/devices", theirs);
    const id = await note(A.adminId, A.id);
    const r = recorder();
    await Promise.all([r.run(), r.run()]);
    await r.run();
    expect(r.seen).toEqual([{ endpoint: mine.endpoint, msg: { title: "Fridge 9 °C", body: "Body", url: "/app/hygiene", tag: id } }]);
    expect((await admin.get("/api/tenant/push")).json().devices[0].last_ok_at).toBeTruthy();
  });
  it("never sends old news, read messages, or anything to a removed person", async () => {
    await admin.post("/api/tenant/push/devices", browser().body);
    await note(A.adminId, A.id, undefined, "Old", { age: "20 minutes" });
    await sys("UPDATE notifications SET read_at = now(), status = 'read' WHERE id = $1", [await note(A.adminId, A.id, undefined, "Read")]);
    const r = recorder();
    await r.run();
    await sys("UPDATE tenants SET status = 'suspended' WHERE id = $1", [A.id]);
    await note(A.adminId, A.id);
    await r.run();
    await sys("UPDATE tenants SET status = 'active' WHERE id = $1", [A.id]);
    expect(r.seen).toEqual([]);
  });
  it("follows the person's lowest priority for new alerts; an alert given to them always arrives", async () => {
    await admin.post("/api/tenant/push/devices", browser().body);
    const cam = (await sys("INSERT INTO cameras (tenant_id, branch_id, name, protocol, status) VALUES ($1, $2, 'Gate', 'rtsp', 'online') RETURNING id", [A.id, A.branchId]))[0].id;
    const alert = async (p: string) => (await sys(`INSERT INTO alerts (tenant_id, camera_id, branch_id, detection_type, priority, title, first_seen_at, last_seen_at, dedup_key) VALUES ($1, $2, $3, 'person', $4, 'x', now(), now(), $5) RETURNING id`,
      [A.id, cam, A.branchId, p, randomUUID()]))[0].id;
    const low = await alert("medium"), high = await alert("high");
    const r = recorder();
    await note(A.adminId, A.id, "alert.new", "Medium", { alert: low }); await note(A.adminId, A.id, "alert.new", "High", { alert: high });
    await note(A.adminId, A.id, "alert.assigned", "Given to you", { alert: low });
    await r.run();
    expect(r.seen.map((x) => x.msg.title).sort()).toEqual(["Given to you", "High"]);
    expect(r.seen.find((x) => x.msg.title === "High")!.msg.url).toBe(`/app/alerts/${high}`);
    expect((await admin.put("/api/tenant/push/preferences", { minPriority: "medium" })).statusCode).toBe(200);
    await note(A.adminId, A.id, "alert.new", "Medium again", { alert: low });
    await r.run();
    expect(r.seen.at(-1)!.msg.title).toBe("Medium again");
  });
  it("tries again after a push service problem and gives up after five; forgets a phone that is gone", async () => {
    await admin.post("/api/tenant/push/devices", browser().body);
    const id = await note(A.adminId, A.id), bad = recorder(() => "retry");
    for (let i = 0; i < 7; i++) { await bad.run(); await sys("UPDATE notifications SET push_next_at = now() WHERE id = $1 AND push_next_at IS NOT NULL", [id]); }
    expect(bad.seen).toHaveLength(5);
    expect((await admin.get("/api/tenant/push")).json().devices[0].last_error).toBe("retry");
    await note(A.adminId, A.id);
    await recorder(() => "gone").run();
    expect((await admin.get("/api/tenant/push")).json().devices).toEqual([]);
  });
  it("the test button uses the same path, and needs a device", async () => {
    expect((await admin.post("/api/tenant/push/test")).json().error.code).toBe("no_devices");
    await admin.post("/api/tenant/push/devices", browser().body);
    expect((await admin.post("/api/tenant/push/test")).statusCode).toBe(200);
    const r = recorder();
    await r.run();
    expect(r.seen).toMatchObject([{ msg: { title: "Test alert from Lensmon AI", url: "/app/settings" } }]);
  });
  it("devices go when a company is erased", async () => {
    await adminB.post("/api/tenant/push/devices", browser().body);
    await t.db.tx(SYSTEM_CONTEXT, (c) => purgeTenant(c, B.id));
    expect(await sys("SELECT 1 FROM push_subscriptions WHERE tenant_id = $1", [B.id])).toEqual([]);
  });
});
