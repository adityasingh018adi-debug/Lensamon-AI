/**
 * Key rotation for CREDENTIALS_ENCRYPTION_KEYS: re-seals every camera credential and two-factor secret
 * that is still under an older key version with the newest key. Old keys stay readable until every row
 * has moved; after a run reports nothing left, the old key can be removed from the setting.
 */
import { SYSTEM_CONTEXT, type Db } from "../db.js";
import type { CredentialVault } from "./credentials.js";
import { resealPushKey } from "../push/service.js";
import { openTotpSecret, sealTotpSecret } from "./totp.js";

/** `tenantId` limits the run to one client (a staged rotation; also used by the tests). */
export async function rotateEncryptionKey(db: Db, vault: CredentialVault, opts: { dryRun?: boolean; tenantId?: string } = {}) {
  const v = vault.currentVersion;
  const t = opts.tenantId ?? null;
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    const creds = (await c.query(
      "SELECT camera_id, tenant_id, ciphertext, iv, auth_tag, key_version FROM camera_credentials WHERE key_version <> $1 AND ($2::uuid IS NULL OR tenant_id = $2) FOR UPDATE", [v, t])).rows;
    const users = (await c.query(
      `SELECT id, totp_secret_enc FROM tenant_users WHERE totp_secret_enc IS NOT NULL AND get_byte(totp_secret_enc, 0) <> $1
       AND ($2::uuid IS NULL OR tenant_id = $2) FOR UPDATE`, [v, t])).rows;
    const pushKey = t ? 0 : await resealPushKey(c, vault, !!opts.dryRun);
    if (!opts.dryRun) {
      for (const r of creds) {
        const aad = `camera:${r.tenant_id}:${r.camera_id}`;
        const plain = vault.open({ ciphertext: r.ciphertext, iv: r.iv, authTag: r.auth_tag, keyVersion: r.key_version }, aad);
        const s = vault.seal(plain, aad);
        await c.query("UPDATE camera_credentials SET ciphertext = $2, iv = $3, auth_tag = $4, key_version = $5, updated_at = now() WHERE camera_id = $1",
          [r.camera_id, s.ciphertext, s.iv, s.authTag, s.keyVersion]);
      }
      for (const u of users) {
        await c.query("UPDATE tenant_users SET totp_secret_enc = $2 WHERE id = $1", [u.id, sealTotpSecret(vault, u.id, openTotpSecret(vault, u.id, u.totp_secret_enc))]);
      }
      if (creds.length + users.length + pushKey > 0) {
        await c.query(
          "INSERT INTO audit_logs (tenant_id, actor_role, action, target_type, target_id, metadata) VALUES (NULL, 'cli', 'platform.encryption_key_rotated', 'system', $1, $2)",
          [String(v), JSON.stringify({ cameraCredentials: creds.length, twoFactorSecrets: users.length, ...(pushKey && { pushKey }) })]);
      }
    }
    return { keyVersion: v, cameraCredentials: creds.length, twoFactorSecrets: users.length, ...(pushKey && { pushKey }), dryRun: !!opts.dryRun };
  });
}
