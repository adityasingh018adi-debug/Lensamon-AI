/** HTTP/RTSP authentication helpers (RFC 2617 / RFC 7616 MD5 digest, and Basic). */
import { createHash, randomBytes } from "node:crypto";

export type Challenge = { scheme: "digest" | "basic"; params: Record<string, string> };

const md5 = (s: string) => createHash("md5").update(s).digest("hex");

/** Parses one or more WWW-Authenticate header values. Prefers Digest over Basic. */
export function parseChallenges(values: string[]): Challenge[] {
  const out: Challenge[] = [];
  for (const raw of values) {
    const m = raw.trim().match(/^(\w+)\s*(.*)$/s);
    if (!m) continue;
    const scheme = m[1]!.toLowerCase();
    if (scheme !== "digest" && scheme !== "basic") continue;
    const params: Record<string, string> = {};
    for (const p of m[2]!.matchAll(/(\w+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g)) {
      params[p[1]!.toLowerCase()] = (p[2] ?? p[3] ?? "").replace(/\\(.)/g, "$1");
    }
    out.push({ scheme, params });
  }
  return out.sort((a, b) => (a.scheme === b.scheme ? 0 : a.scheme === "digest" ? -1 : 1));
}

export class DigestState {
  private nc = 0;
  constructor(private challenge: Challenge, private username: string, private password: string) {}

  header(method: string, uri: string): string {
    const { scheme, params } = this.challenge;
    if (scheme === "basic") {
      return "Basic " + Buffer.from(`${this.username}:${this.password}`).toString("base64");
    }
    const realm = params.realm ?? "";
    const nonce = params.nonce ?? "";
    const algorithm = (params.algorithm ?? "MD5").toUpperCase();
    const qop = (params.qop ?? "").split(",").map((s) => s.trim()).find((q) => q === "auth");
    let ha1 = md5(`${this.username}:${realm}:${this.password}`);
    const cnonce = randomBytes(8).toString("hex");
    if (algorithm === "MD5-SESS") ha1 = md5(`${ha1}:${nonce}:${cnonce}`);
    const ha2 = md5(`${method}:${uri}`);
    const parts = [`username="${this.username}"`, `realm="${realm}"`, `nonce="${nonce}"`, `uri="${uri}"`];
    if (qop) {
      const nc = (++this.nc).toString(16).padStart(8, "0");
      parts.push(`response="${md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)}"`, `qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
    } else {
      parts.push(`response="${md5(`${ha1}:${nonce}:${ha2}`)}"`);
    }
    if (params.opaque) parts.push(`opaque="${params.opaque}"`);
    if (params.algorithm) parts.push(`algorithm=${params.algorithm}`);
    return "Digest " + parts.join(", ");
  }
}
