/**
 * AES-256-GCM envelope for camera credentials. Keys are versioned so they can be rotated:
 * new data is encrypted with the highest version; old versions remain readable.
 * In production, keep CREDENTIALS_ENCRYPTION_KEYS in a secret manager (or replace this with a
 * KMS data-key envelope). Plaintext credentials are only ever decrypted server-side by the
 * gateway/edge provisioning code — never returned by any API.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type Sealed = { ciphertext: Buffer; iv: Buffer; authTag: Buffer; keyVersion: number };

export class CredentialVault {
  private keys = new Map<number, Buffer>();
  private current: number;

  constructor(spec: string) {
    for (const part of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
      const [v, b64] = part.split(":");
      const version = Number(v);
      const key = Buffer.from(b64 ?? "", "base64");
      if (!Number.isInteger(version) || version < 1 || key.length !== 32) {
        throw new Error("CREDENTIALS_ENCRYPTION_KEYS must be 'version:base64(32 bytes)' entries");
      }
      this.keys.set(version, key);
    }
    if (this.keys.size === 0) throw new Error("No credential encryption keys configured");
    this.current = Math.max(...this.keys.keys());
  }

  /** The key version new data is sealed with (the highest configured). */
  get currentVersion(): number { return this.current; }

  seal(plaintext: string, aad: string): Sealed {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.keys.get(this.current)!, iv);
    cipher.setAAD(Buffer.from(aad));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return { ciphertext, iv, authTag: cipher.getAuthTag(), keyVersion: this.current };
  }

  /** aad binds the ciphertext to its row (e.g. tenantId:cameraId) so it cannot be moved to another camera. */
  open(sealed: Sealed, aad: string): string {
    const key = this.keys.get(sealed.keyVersion);
    if (!key) throw new Error(`Encryption key version ${sealed.keyVersion} is not available`);
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.iv);
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(sealed.authTag);
    return Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]).toString("utf8");
  }
}
