/**
 * Phase 8: evidence in object storage, secrets from files, storage configuration.
 *
 * The snapshot flow runs against an in-memory store always, and against a real S3-compatible
 * server when TEST_S3_ENDPOINT, TEST_S3_ACCESS_KEY_ID, TEST_S3_SECRET_ACCESS_KEY and TEST_S3_BUCKET
 * are set (the lab and CI use SeaweedFS; see docs/testing.md).
 */
import { randomUUID } from "node:crypto";
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig, resolveFileSecrets } from "../src/config.js";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { purgeTenant } from "../src/privacy/retention.js";
import { drainStorageDeletions } from "../src/storage/deletions.js";
import { S3ObjectStore, type ObjectStore } from "../src/storage/objects.js";
import { pruneAiData } from "../src/workers/notifications.js";
import { TEST_MIGRATOR_URL } from "./env.js";
import { Agent, createTenant, makeApp, type TestCtx } from "./helpers.js";

const AI_TOKEN = "ai-service-token-storage-test-0123456789";
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9), Buffer.from([0xff, 0xd9])]);

/** In-memory store that records every call, so tests can prove what was (not) read. */
class MemoryStore implements ObjectStore {
  readonly kind = "s3" as const;
  objects = new Map<string, Buffer>();
  gets: string[] = [];
  failDeletes = false;
  async put(key: string, body: Buffer) { this.objects.set(key, Buffer.from(body)); }
  async get(key: string) { this.gets.push(key); return this.objects.get(key) ?? null; }
  async deleteMany(keys: string[]) {
    if (this.failDeletes) throw new Error("storage unavailable");
    for (const k of keys) this.objects.delete(k);
    return [];
  }
  async check() {}
}

const s3env = {
  endpoint: process.env.TEST_S3_ENDPOINT, bucket: process.env.TEST_S3_BUCKET ?? "lensmon-test",
  key: process.env.TEST_S3_ACCESS_KEY_ID, secret: process.env.TEST_S3_SECRET_ACCESS_KEY,
};
const haveS3 = !!(s3env.endpoint && s3env.key && s3env.secret);

async function realS3(): Promise<S3ObjectStore> {
  const client = new S3Client({ region: "us-east-1", endpoint: s3env.endpoint, forcePathStyle: true,
    credentials: { accessKeyId: s3env.key!, secretAccessKey: s3env.secret! } });
  await client.send(new CreateBucketCommand({ Bucket: s3env.bucket })).catch((e) => {
    if (!/BucketAlreadyOwnedByYou|BucketAlreadyExists/.test(String(e.name))) throw e;
  });
  return new S3ObjectStore(s3env.bucket, { endpoint: s3env.endpoint, region: "us-east-1", accessKeyId: s3env.key,
    secretAccessKey: s3env.secret, forcePathStyle: true });
}

describe("secrets from files (X_FILE)", () => {
  const files: Record<string, string> = { "/run/secrets/session": "s".repeat(40) + "\n", "/run/secrets/s3": "abc" };
  const read = (p: string) => { if (!(p in files)) throw new Error("ENOENT"); return files[p]!; };

  it("reads a known variable from its file and strips the final newline", () => {
    const env = resolveFileSecrets({ SESSION_SECRET_FILE: "/run/secrets/session", S3_SECRET_ACCESS_KEY_FILE: "/run/secrets/s3" }, read);
    expect(env.SESSION_SECRET).toBe("s".repeat(40));
    expect(env.S3_SECRET_ACCESS_KEY).toBe("abc");
    expect(env.SESSION_SECRET_FILE).toBeUndefined();
  });

  it("refuses both X and X_FILE, and an unreadable file", () => {
    expect(() => resolveFileSecrets({ SESSION_SECRET: "x", SESSION_SECRET_FILE: "/run/secrets/session" }, read)).toThrow(/either/);
    expect(() => resolveFileSecrets({ SESSION_SECRET_FILE: "/nope" }, read)).toThrow(/cannot read/);
  });

  it("ignores _FILE variables that are not Lensmon settings", () => {
    expect(resolveFileSecrets({ HISTFILE: "/x", SOME_OTHER_FILE: "/x" }, read)).toEqual({ HISTFILE: "/x", SOME_OTHER_FILE: "/x" });
  });
});

describe("storage configuration", () => {
  const base = { DATABASE_URL: "postgres://x", SESSION_SECRET: "x".repeat(40), CREDENTIALS_ENCRYPTION_KEYS: "1:abc" };
  it("empty values count as not set (Docker Compose passes unset ${X:-} as an empty string)", () => {
    const c = loadConfig({ ...base, RAZORPAY_KEY_ID: "", SENTRY_DSN: "", S3_SERVER_SIDE_ENCRYPTION: "", AI_SERVICE_TOKEN: "", STORAGE_DRIVER: "" });
    expect(c.RAZORPAY_KEY_ID).toBeUndefined();
    expect(c.SENTRY_DSN).toBeUndefined();
    expect(c.AI_SERVICE_TOKEN).toBeUndefined();
    expect(c.STORAGE_DRIVER).toBe("db");
  });

  it("s3 needs a bucket and both keys or neither", () => {
    expect(() => loadConfig({ ...base, STORAGE_DRIVER: "s3" })).toThrow(/S3_BUCKET/);
    expect(() => loadConfig({ ...base, STORAGE_DRIVER: "s3", S3_BUCKET: "b", S3_ACCESS_KEY_ID: "k" })).toThrow(/both/);
    expect(loadConfig({ ...base, STORAGE_DRIVER: "s3", S3_BUCKET: "b" }).STORAGE_DRIVER).toBe("s3");
  });
  it("production refuses plain http to a public endpoint, allows a private service name", () => {
    const prod = { ...base, NODE_ENV: "production", EMAIL_PROVIDER: "none", STORAGE_DRIVER: "s3", S3_BUCKET: "b" };
    expect(() => loadConfig({ ...prod, S3_ENDPOINT: "http://s3.example.com" })).toThrow(/https/);
    expect(loadConfig({ ...prod, S3_ENDPOINT: "http://seaweedfs:8333" }).S3_ENDPOINT).toBe("http://seaweedfs:8333");
    expect(loadConfig({ ...prod, S3_ENDPOINT: "https://abc.r2.cloudflarestorage.com" }).S3_ENDPOINT).toContain("https");
  });
});

describe.runIf(haveS3)("S3ObjectStore against a real S3-compatible server", () => {
  it("put, get, missing key, delete (including missing keys), bucket check", async () => {
    const s = await realS3();
    await s.check();
    const key = `tenants/${randomUUID()}/snapshots/${randomUUID()}.jpg`;
    await s.put(key, JPEG, "image/jpeg");
    expect((await s.get(key))!.equals(JPEG)).toBe(true);
    expect(await s.get(key.replace(/[0-9a-f-]{36}\.jpg$/, `${randomUUID()}.jpg`))).toBeNull();
    expect(await s.deleteMany([key, `tenants/${randomUUID()}/snapshots/${randomUUID()}.jpg`])).toEqual([]);
    expect(await s.get(key)).toBeNull();
  });

  it("wrong credentials are refused", async () => {
    const bad = new S3ObjectStore(s3env.bucket, { endpoint: s3env.endpoint, region: "us-east-1", accessKeyId: s3env.key,
      secretAccessKey: "wrong-secret-wrong-secret", forcePathStyle: true });
    await expect(bad.put(`tenants/${randomUUID()}/snapshots/${randomUUID()}.jpg`, JPEG, "image/jpeg")).rejects.toThrow();
  });
});

const modes: [string, () => Promise<ObjectStore>][] = [["in-memory store", async () => new MemoryStore()]];
if (haveS3) modes.push(["real S3-compatible server", realS3]);

describe.each(modes)("evidence snapshots in object storage (%s)", (_name, makeStore) => {
  let t: TestCtx;
  let store: ObjectStore;
  let A: Awaited<ReturnType<typeof createTenant>>, B: Awaited<ReturnType<typeof createTenant>>;
  let adminA: Agent, adminB: Agent;
  let camA: string, ruleA: string;

  const post = (cameraId: string, ruleId: string) => t.app.inject({
    method: "POST", url: "/api/internal/ai/events", headers: { authorization: `Bearer ${AI_TOKEN}` },
    payload: { eventId: randomUUID(), cameraId, ruleId, detectionType: "person", label: "person", confidence: 0.9, bbox: [0.1, 0.1, 0.2, 0.2],
      objectCount: 1, message: "Person", frameTs: new Date().toISOString(), snapshotJpeg: JPEG.toString("base64") },
  });
  const rows = (tenantId: string) => t.db.tx(SYSTEM_CONTEXT, async (c) =>
    (await c.query("SELECT key, storage, object_key, data, bytes FROM media_objects WHERE tenant_id = $1", [tenantId])).rows);
  const queued = (prefix: string) => t.db.tx(SYSTEM_CONTEXT, async (c) =>
    (await c.query("SELECT object_key, attempts FROM storage_deletions WHERE object_key LIKE $1", [`${prefix}%`])).rows);

  async function aiCamera(tenant: typeof A, admin: Agent) {
    const cam = await t.db.tx(SYSTEM_CONTEXT, async (c) => (await c.query(
      `INSERT INTO cameras (tenant_id, branch_id, name, protocol, connection_mode, host, port, rtsp_path, rtsp_sub_path, status)
       VALUES ($1, $2, 'Gate', 'rtsp', 'direct', 'cam.example.com', 554, '/main', '/sub', 'online') RETURNING id`,
      [tenant.id, tenant.branchId])).rows[0].id as string);
    expect((await admin.put(`/api/tenant/cameras/${cam}/ai`, { enabled: true })).statusCode).toBe(200);
    const r = await admin.post(`/api/tenant/cameras/${cam}/rules`, { name: "People", detectionType: "person" });
    expect(r.statusCode).toBe(200);
    return { cam, rule: r.json().rule.id as string };
  }

  beforeAll(async () => {
    store = await makeStore();
    t = await makeApp({ env: { AI_SERVICE_TOKEN: AI_TOKEN }, overrides: { objects: store } });
    A = await createTenant(t.db, "StoreA");
    B = await createTenant(t.db, "StoreB");
    adminA = await new Agent(t.app).login(A.adminEmail);
    adminB = await new Agent(t.app).login(B.adminEmail);
    ({ cam: camA, rule: ruleA } = await aiCamera(A, adminA));
  });
  afterAll(async () => { await t.app.close(); await t.db.close(); });

  it("stores the snapshot in the bucket under the tenant's prefix, not in the database", async () => {
    expect((await post(camA, ruleA)).statusCode).toBe(200);
    const [row] = await rows(A.id);
    expect(row).toMatchObject({ storage: "s3", data: null, bytes: JPEG.length });
    expect(row.object_key).toMatch(new RegExp(`^tenants/${A.id}/snapshots/[0-9a-f-]{36}\\.jpg$`));
    expect(row.key.split("/")[1]).toBe(row.object_key.split("/")[3]);
    expect((await store.get(row.object_key))!.equals(JPEG)).toBe(true);
  });

  it("serves it to the owner only; another tenant is refused before the bucket is read", async () => {
    const alert = (await adminA.get("/api/tenant/alerts")).json().alerts[0];
    const url = (await adminA.get(`/api/tenant/alerts/${alert.id}`)).json().alert.snapshot_url as string;
    const own = await adminA.get(url);
    expect(own.statusCode).toBe(200);
    expect(own.headers["content-type"]).toBe("image/jpeg");
    expect(own.rawPayload.equals(JPEG)).toBe(true);
    if (store instanceof MemoryStore) store.gets = [];
    expect((await adminB.get(url)).statusCode).toBe(404);
    if (store instanceof MemoryStore) expect(store.gets).toEqual([]);
  });

  it("the database refuses an object key outside the row's tenant prefix", async () => {
    const owner = new pg.Client({ connectionString: TEST_MIGRATOR_URL });
    await owner.connect();
    try {
      await owner.query("SELECT set_config('app.is_platform_admin', 'true', false)");
      await expect(owner.query(
        `INSERT INTO media_objects (key, tenant_id, camera_id, kind, content_type, storage, object_key, bytes, expires_at)
         VALUES ($1, $2, $3, 'snapshot', 'image/jpeg', 's3', $4, 10, now() + interval '1 day')`,
        [`snapshots/${randomUUID()}.jpg`, A.id, camA, `tenants/${B.id}/snapshots/${randomUUID()}.jpg`])).rejects.toThrow(/media_objects_key_tenant/);
      await expect(owner.query(
        `INSERT INTO media_objects (key, tenant_id, camera_id, kind, content_type, storage, data, object_key, bytes, expires_at)
         VALUES ($1, $2, $3, 'snapshot', 'image/jpeg', 's3', '\\xff'::bytea, $4, 10, now() + interval '1 day')`,
        [`snapshots/${randomUUID()}.jpg`, A.id, camA, `tenants/${A.id}/snapshots/${randomUUID()}.jpg`])).rejects.toThrow(/media_objects_storage_payload/);
    } finally { await owner.end(); }
  });

  it("expiry deletes the row; the worker then deletes the object; a storage outage is retried, not forgotten", async () => {
    const [row] = await rows(A.id);
    const owner = new pg.Client({ connectionString: TEST_MIGRATOR_URL });
    await owner.connect();
    await owner.query("SELECT set_config('app.is_platform_admin', 'true', false)");
    await owner.query("UPDATE media_objects SET expires_at = now() - interval '1 minute' WHERE tenant_id = $1", [A.id]);
    expect((await pruneAiData(t.db, 90)).snapshots).toBe(1);
    expect(await queued(`tenants/${A.id}/`)).toHaveLength(1);

    if (store instanceof MemoryStore) {
      store.failDeletes = true;
      const r = await drainStorageDeletions(t.db, store);
      expect(r).toMatchObject({ deleted: 0, failed: 1 });
      expect((await queued(`tenants/${A.id}/`))[0].attempts).toBe(1);
      store.failDeletes = false;
      await owner.query("UPDATE storage_deletions SET next_try_at = now() WHERE object_key LIKE $1", [`tenants/${A.id}/%`]);
    }
    await owner.end();
    const r = await drainStorageDeletions(t.db, store);
    expect(r.failed).toBe(0);
    expect(r.deleted).toBeGreaterThanOrEqual(1);
    expect(await queued(`tenants/${A.id}/`)).toHaveLength(0);
    expect(await store.get(row.object_key)).toBeNull();
  });

  it("purging a company queues every one of its objects for deletion", async () => {
    const { cam, rule } = await aiCamera(B, adminB);
    expect((await post(cam, rule)).statusCode).toBe(200);
    expect((await post(cam, rule)).statusCode).toBe(200);
    const keys = (await rows(B.id)).map((r) => r.object_key);
    expect(keys.length).toBeGreaterThanOrEqual(1);
    await t.db.tx(SYSTEM_CONTEXT, (c) => purgeTenant(c, B.id));
    expect((await queued(`tenants/${B.id}/`)).map((r) => r.object_key).sort()).toEqual(keys.sort());
    await drainStorageDeletions(t.db, store);
    for (const k of keys) expect(await store.get(k)).toBeNull();
  });

  it("a tenant context cannot read or empty the deletion queue", async () => {
    const n = await t.db.tx({ tenantId: A.id, userId: A.adminId, isPlatformAdmin: false }, async (c) =>
      (await c.query("DELETE FROM storage_deletions")).rowCount);
    expect(n).toBe(0);
  });
});
