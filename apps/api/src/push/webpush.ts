/**
 * Web Push: encrypts a message for one browser (RFC 8291, aes128gcm) and signs the request with this
 * installation's key (VAPID, RFC 8292). Only Node's crypto is used; test/push.test.ts checks the RFC's own example.
 */
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";

export type PushKeys = { publicKey: string; privateKey: string };
export type PushTarget = { endpoint: string; p256dh: string; auth: string };
export type PushResult = "sent" | "gone" | "retry" | "failed";
export type PushSend = (t: PushTarget, payload: string, o: { keys: PushKeys; subject: string; urgent: boolean }) => Promise<{ result: PushResult; detail?: string }>;

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const raw = (s: string) => Buffer.from(s, "base64url");

/** The push services of Chrome, Edge, Firefox and Safari. The address comes from a browser, so anything else is refused. */
const HOSTS = [/^fcm\.googleapis\.com$/, /^jmt17\.google\.com$/, /^[a-z0-9.-]+\.push\.services\.mozilla\.com$/, /^[a-z0-9.-]+\.push\.apple\.com$/, /^[a-z0-9.-]+\.notify\.windows\.com$/];
export function isPushEndpoint(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const u = new URL(endpoint);
  return u.protocol === "https:" && !u.port && !u.username && !u.password && HOSTS.some((h) => h.test(u.hostname));
}
/** A public key on the P-256 curve and a 16-byte secret, as browsers make them. */
export function validPushKeys(p256dh: string, auth: string): boolean {
  if (raw(p256dh).length !== 65 || raw(auth).length !== 16) return false;
  try { const e = createECDH("prime256v1"); e.generateKeys(); e.computeSecret(raw(p256dh)); return true; } catch { return false; }
}

export function newPushKeys(): PushKeys {
  const e = createECDH("prime256v1");
  e.generateKeys();
  return { publicKey: b64(e.getPublicKey()), privateKey: b64(Buffer.concat([Buffer.alloc(32), e.getPrivateKey()]).subarray(-32)) };
}

export function encryptPush(payload: string, p256dh: string, auth: string, fixed?: { privateKey: string; salt: string }): Buffer {
  const own = createECDH("prime256v1");
  if (fixed) own.setPrivateKey(raw(fixed.privateKey)); else own.generateKeys();
  const salt = fixed ? raw(fixed.salt) : randomBytes(16);
  const theirs = raw(p256dh), mine = own.getPublicKey();
  const hkdf = (ikm: Uint8Array, s: Uint8Array, info: Uint8Array, n: number) => Buffer.from(hkdfSync("sha256", ikm, s, info, n));
  const ikm = hkdf(own.computeSecret(theirs), raw(auth), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, mine]), 32);
  const cipher = createCipheriv("aes-128-gcm", hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16), hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  // Header (salt, record size, our key), then one record: the text, the end mark 0x02 and the tag.
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, cipher.update(payload, "utf8"), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
}

export function vapidHeader(endpoint: string, keys: PushKeys, subject: string, now = Date.now()): string {
  const pub = raw(keys.publicKey);
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)), d: keys.privateKey } });
  const part = (o: object) => b64(Buffer.from(JSON.stringify(o)));
  const text = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  return `vapid t=${text}.${b64(sign("sha256", Buffer.from(text), { key, dsaEncoding: "ieee-p1363" }))}, k=${keys.publicKey}`;
}

export const sendPush: PushSend = async (t, payload, o) => {
  if (!isPushEndpoint(t.endpoint)) return { result: "gone" };
  try {
    const res = await fetch(t.endpoint, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000), body: new Uint8Array(encryptPush(payload, t.p256dh, t.auth)),
      // Kept for a phone that is off for up to 4 hours; older news is not worth waking someone for.
      headers: { "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "14400", urgency: o.urgent ? "high" : "normal", authorization: vapidHeader(t.endpoint, o.keys, o.subject) },
    });
    await res.body?.cancel();
    if (res.ok) return { result: "sent" };
    if (res.status === 404 || res.status === 410) return { result: "gone" };
    return { result: res.status === 429 || res.status >= 500 ? "retry" : "failed", detail: `Push service answered ${res.status}` };
  } catch (e) {
    return { result: "retry", detail: `Push service not reached: ${(e as Error).name}` };
  }
};
