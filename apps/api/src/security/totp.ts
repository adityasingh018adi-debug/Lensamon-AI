/**
 * Time-based one-time passwords (RFC 6238 over RFC 4226), as used by authenticator apps
 * (Google Authenticator, Microsoft Authenticator, Authy, 1Password, …): SHA-1, 6 digits,
 * 30-second steps. Implemented with node:crypto only.
 */
import { createHmac, randomBytes } from "node:crypto";
import type { CredentialVault, Sealed } from "./credentials.js";
import { sha256 } from "./tokens.js";

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Codes from one step before or after are accepted, to allow for clock drift. */
export const TOTP_WINDOW = 1;

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/=+$/, "").replace(/\s+/g, "");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error("invalid base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new random 160-bit secret, base32 encoded (32 characters). */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function stepAt(time: number): number {
  return Math.floor(time / 1000 / TOTP_STEP_SECONDS);
}

export function hotp(secret: Buffer, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export function totpCode(secretB32: string, time = Date.now()): string {
  return hotp(base32Decode(secretB32), stepAt(time));
}

/**
 * Checks a code. Returns the matched step, or null. A step at or before `lastStep` is
 * refused, so a code (or an earlier one) can never be used twice.
 */
export function verifyTotp(secretB32: string, code: string, lastStep: number | null, time = Date.now()): number | null {
  const c = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const secret = base32Decode(secretB32);
  const now = stepAt(time);
  let matched: number | null = null;
  for (let s = now - TOTP_WINDOW; s <= now + TOTP_WINDOW; s++) {
    // Compare every candidate (no early exit) so timing does not reveal which step matched.
    if (hotp(secret, s) === c && matched === null) matched = s;
  }
  if (matched === null) return null;
  if (lastStep !== null && matched <= lastStep) return null;
  return matched;
}

/** otpauth:// URI that authenticator apps read from the QR code. */
export function otpauthUri(secretB32: string, account: string, issuer = "Lensmon AI"): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({ secret: secretB32, issuer, algorithm: "SHA1", digits: String(TOTP_DIGITS), period: String(TOTP_STEP_SECONDS) });
  return `otpauth://totp/${label}?${q.toString()}`;
}

// ------------------------------------------------------------------ sealed storage
const aad = (userId: string) => `totp:${userId}`;

export function sealTotpSecret(vault: CredentialVault, userId: string, secretB32: string): Buffer {
  const s = vault.seal(secretB32, aad(userId));
  return Buffer.concat([Buffer.from([s.keyVersion]), s.iv, s.authTag, s.ciphertext]);
}

export function openTotpSecret(vault: CredentialVault, userId: string, packed: Buffer): string {
  const sealed: Sealed = {
    keyVersion: packed[0]!,
    iv: packed.subarray(1, 13),
    authTag: packed.subarray(13, 29),
    ciphertext: packed.subarray(29),
  };
  return vault.open(sealed, aad(userId));
}

// ------------------------------------------------------------------ recovery codes
const RC_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I

/** Ten codes like "K7QD-M2XP-9HTA" (60 bits each). */
export function newRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () => {
    const b = randomBytes(12);
    const chars = [...b].map((x) => RC_ALPHABET[x & 31]).join("");
    return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  });
}

export function normaliseRecoveryCode(code: string): string {
  const c = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length === 12 ? `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}` : c;
}

export const hashRecoveryCode = (code: string) => sha256(`rc:${normaliseRecoveryCode(code)}`);
