/** Phase 8: rotating CREDENTIALS_ENCRYPTION_KEYS re-seals camera passwords and 2FA secrets. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, SYSTEM_CONTEXT, type Db } from "../src/db.js";
import { CredentialVault } from "../src/security/credentials.js";
import { rotateEncryptionKey } from "../src/security/rotate.js";
import { openTotpSecret } from "../src/security/totp.js";
import { loadCredentials, saveCredentials } from "../src/cameras/service.js";
import { createTenant, enableTotp } from "./helpers.js";
import { TEST_DATABASE_URL } from "./env.js";

const K1 = `1:${Buffer.alloc(32, 7).toString("base64")}`; // the key makeApp and the helpers use
const K2 = `2:${Buffer.alloc(32, 9).toString("base64")}`;
let db: Db;
let T: Awaited<ReturnType<typeof createTenant>>;
let cameraId: string;
beforeAll(async () => {
  db = createDb(TEST_DATABASE_URL);
  T = await createTenant(db, "Rotate");
  cameraId = await db.tx(SYSTEM_CONTEXT, async (c) => {
    const id = (await c.query("INSERT INTO cameras (tenant_id, branch_id, name, protocol, host) VALUES ($1, $2, 'Gate', 'rtsp', '192.0.2.10') RETURNING id", [T.id, T.branchId])).rows[0].id;
    await saveCredentials(c, new CredentialVault(K1), T.id, id, { username: "admin", password: "cam-secret-1" });
    return id;
  });
});
afterAll(async () => { await db.close(); });

describe("encryption key rotation", () => {
  it("re-seals one client's secrets with the newest key; old key no longer needed; second run is a no-op", async () => {
    const secret = await enableTotp(db, T.adminEmail);
    const both = new CredentialVault(`${K1},${K2}`);
    expect(await rotateEncryptionKey(db, both, { dryRun: true, tenantId: T.id })).toMatchObject({ keyVersion: 2, cameraCredentials: 1, twoFactorSecrets: 1, dryRun: true });

    expect(await rotateEncryptionKey(db, both, { tenantId: T.id })).toMatchObject({ cameraCredentials: 1, twoFactorSecrets: 1 });
    const onlyNew = new CredentialVault(K2);
    const creds = await db.tx(SYSTEM_CONTEXT, (c) => loadCredentials(c, onlyNew, T.id, cameraId));
    expect(creds).toEqual({ username: "admin", password: "cam-secret-1" });
    const u = (await db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT id, totp_secret_enc FROM tenant_users WHERE email = $1", [T.adminEmail]))).rows[0];
    expect(openTotpSecret(onlyNew, u.id, u.totp_secret_enc)).toBe(secret);
    await expect(db.tx(SYSTEM_CONTEXT, (c) => loadCredentials(c, new CredentialVault(K1), T.id, cameraId))).rejects.toThrow(/key version 2/);

    expect(await rotateEncryptionKey(db, both, { tenantId: T.id })).toMatchObject({ cameraCredentials: 0, twoFactorSecrets: 0 });
    const audit = (await db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT metadata FROM audit_logs WHERE action = 'platform.encryption_key_rotated' ORDER BY created_at DESC LIMIT 1"))).rows[0];
    expect(audit.metadata).toEqual({ cameraCredentials: 1, twoFactorSecrets: 1 });
  });
});
