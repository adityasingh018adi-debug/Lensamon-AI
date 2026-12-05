import type pg from "pg";
import { randomToken, sha256 } from "../security/tokens.js";

/** Creates a one-time token (invite or reset). Returns the raw token, which is only ever emailed/shown once. */
export async function issueUserToken(
  c: pg.PoolClient,
  user: { id: string; tenantId: string | null },
  purpose: "invite" | "reset",
): Promise<string> {
  const token = randomToken(32);
  const ttl = purpose === "invite" ? "7 days" : "30 minutes";
  // Invalidate earlier unused tokens of the same purpose.
  await c.query(
    "UPDATE password_reset_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL",
    [user.id, purpose],
  );
  await c.query(
    `INSERT INTO password_reset_tokens (token_hash, user_id, tenant_id, purpose, expires_at)
     VALUES ($1, $2, $3, $4, now() + $5::interval)`,
    [sha256(token), user.id, user.tenantId, purpose, ttl],
  );
  return token;
}

export const inviteLink = (origin: string, token: string) => `${origin}/accept-invite?token=${encodeURIComponent(token)}`;
export const resetLink = (origin: string, token: string) => `${origin}/reset-password?token=${encodeURIComponent(token)}`;
