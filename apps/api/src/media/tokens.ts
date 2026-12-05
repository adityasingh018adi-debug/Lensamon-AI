/**
 * Short-lived signed playback tokens. The browser gets one per camera stream from the API
 * (after permission checks) and hands it to the media gateway, which asks the API to verify it.
 *
 *   v1.<base64url(json payload)>.<base64url(HMAC-SHA256)>
 *
 * `exp` limits when a session may START; `sessionExp` is when the gateway must END it, so a
 * removed permission stops video within that window even for a viewer who never reloads.
 */
import { createHmac } from "node:crypto";
import { safeEqual } from "../security/tokens.js";

export type PlaybackClaims = { p: string; u: string; t: string; exp: number; sx: number };

export const START_WINDOW_SEC = 120;
export const SESSION_MAX_SEC = 30 * 60;

const sig = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("base64url");

export function signPlayback(secret: string, claims: { path: string; userId: string; tenantId: string }, nowSec = Math.floor(Date.now() / 1000)): { token: string; expiresAt: string; sessionEndsAt: string } {
  const payload: PlaybackClaims = { p: claims.path, u: claims.userId, t: claims.tenantId, exp: nowSec + START_WINDOW_SEC, sx: nowSec + SESSION_MAX_SEC };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return {
    token: `v1.${body}.${sig(secret, `v1.${body}`)}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
    sessionEndsAt: new Date(payload.sx * 1000).toISOString(),
  };
}

export function verifyPlayback(secret: string, token: string, path: string, nowSec = Math.floor(Date.now() / 1000)): PlaybackClaims | null {
  if (typeof token !== "string" || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  if (!safeEqual(parts[2]!, sig(secret, `v1.${parts[1]}`))) return null;
  let c: PlaybackClaims;
  try { c = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")); } catch { return null; }
  if (typeof c?.p !== "string" || typeof c.exp !== "number" || typeof c.sx !== "number") return null;
  if (c.p !== path || c.exp < nowSec) return null;
  return c;
}
