/**
 * Minimal ONVIF client (Profile S): device information, media profiles and RTSP stream URIs.
 * Like the RTSP probe, it connects only to an already-validated IP, sends the user-entered host
 * in the Host header, and caps response sizes. Supports WS-Security UsernameToken digest and
 * HTTP digest (some firmware wants one, some the other).
 */
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import { DigestState, parseChallenges } from "./digest.js";
import { fail, type ProbeFail } from "./rtsp.js";
import { normaliseRtspPath } from "./templates.js";

export type OnvifProfile = {
  token: string; name: string; encoding: string | null; width: number | null; height: number | null;
  fps: number | null; streamPath: string | null; streamPort: number | null;
};
export type OnvifResult = { ok: true; manufacturer: string | null; model: string | null; firmware: string | null; profiles: OnvifProfile[] } | ProbeFail;

export type OnvifTarget = { address: string; port: number; hostHeader: string; username?: string | null; password?: string | null; timeoutMs?: number };

const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, attributeNamePrefix: "@_", parseTagValue: false });

type HttpRes = { status: number; headers: http.IncomingHttpHeaders; body: string };

function post(t: OnvifTarget, path: string, body: string, authorization?: string): Promise<HttpRes> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: t.address, port: t.port, path, method: "POST", timeout: t.timeoutMs ?? 8000,
      headers: {
        Host: t.port === 80 ? t.hostHeader : `${t.hostHeader}:${t.port}`,
        "Content-Type": "application/soap+xml; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "User-Agent": "LensmonAI-Probe/1.0",
        ...(authorization ? { Authorization: authorization } : {}),
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => { size += c.length; if (size > 512 * 1024) req.destroy(new Error("response too large")); else chunks.push(c); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    req.on("error", reject);
    req.end(body);
  });
}

export function find(node: unknown, key: string): any {
  if (!node || typeof node !== "object") return undefined;
  if (key in (node as Record<string, unknown>)) return (node as Record<string, unknown>)[key];
  for (const v of Object.values(node as Record<string, unknown>)) {
    const r = find(v, key);
    if (r !== undefined) return r;
  }
  return undefined;
}
export const text = (v: unknown): string | null => (v === undefined || v === null ? null : typeof v === "object" ? ((v as any)["#text"] ?? null) : String(v));
const num = (v: unknown): number | null => { const n = Number(text(v)); return Number.isFinite(n) && n > 0 ? n : null; };
export const xmlEscape = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]!));

export class OnvifClient {
  private clockOffsetMs = 0;
  private httpAuth: DigestState | null = null;

  constructor(private t: OnvifTarget) {}

  private security(): string {
    if (!this.t.username) return "";
    const nonce = randomBytes(16);
    const created = new Date(Date.now() + this.clockOffsetMs).toISOString().replace(/\.\d{3}Z$/, "Z");
    const digest = createHash("sha1").update(Buffer.concat([nonce, Buffer.from(created), Buffer.from(this.t.password ?? "")])).digest("base64");
    return `<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
<UsernameToken><Username>${xmlEscape(this.t.username)}</Username>
<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>
<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce.toString("base64")}</Nonce>
<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>
</UsernameToken></Security></s:Header>`;
  }

  async call(path: string, bodyXml: string, withAuth = true): Promise<{ ok: true; doc: any } | { ok: false; kind: "auth" | "http" | "fault"; detail: string }> {
    const envelope = `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema" xmlns:timg="http://www.onvif.org/ver20/imaging/wsdl">${withAuth ? this.security() : ""}<s:Body>${bodyXml}</s:Body></s:Envelope>`;
    let res = await post(this.t, path, envelope, this.httpAuth?.header("POST", path));
    if (res.status === 401 && this.t.username && !this.httpAuth) {
      const ch = parseChallenges([res.headers["www-authenticate"]].flat().filter((v): v is string => !!v))[0];
      if (ch) {
        this.httpAuth = new DigestState(ch, this.t.username, this.t.password ?? "");
        res = await post(this.t, path, envelope, this.httpAuth.header("POST", path));
      }
    }
    if (res.status === 401 || res.status === 403) return { ok: false, kind: "auth", detail: String(res.status) };
    let doc: any;
    try { doc = parser.parse(res.body); } catch { return { ok: false, kind: "http", detail: `unparseable ${res.status}` }; }
    const fault = find(doc, "Fault");
    if (fault) {
      const s = JSON.stringify(fault);
      return { ok: false, kind: /NotAuthorized|Authority|Sender.*auth|password/i.test(s) ? "auth" : "fault", detail: s.slice(0, 300) };
    }
    if (res.status !== 200 || !find(doc, "Envelope") && !find(doc, "Body")) return { ok: false, kind: "http", detail: String(res.status) };
    return { ok: true, doc };
  }

  async syncClock(): Promise<void> {
    const r = await this.call("/onvif/device_service", "<tds:GetSystemDateAndTime/>", false).catch(() => null);
    if (!r?.ok) return;
    const utc = find(r.doc, "UTCDateTime");
    const d = find(utc, "Date"), tm = find(utc, "Time");
    if (!d || !tm) return;
    const cam = Date.UTC(Number(text(d.Year)), Number(text(d.Month)) - 1, Number(text(d.Day)), Number(text(tm.Hour)), Number(text(tm.Minute)), Number(text(tm.Second)));
    if (Number.isFinite(cam)) this.clockOffsetMs = cam - Date.now();
  }
}

export async function onvifDiscover(t: OnvifTarget): Promise<OnvifResult> {
  const c = new OnvifClient(t);
  try {
    await c.syncClock();
    const info = await c.call("/onvif/device_service", "<tds:GetDeviceInformation/>");
    if (!info.ok) return info.kind === "auth" ? fail("auth_failed", "ONVIF") : fail("onvif_not_supported", info.detail);

    let mediaPath = "/onvif/media_service";
    const caps = await c.call("/onvif/device_service", '<tds:GetCapabilities><tds:Category>Media</tds:Category></tds:GetCapabilities>');
    if (caps.ok) {
      const xaddr = text(find(find(caps.doc, "Media"), "XAddr"));
      // Cameras behind NAT often report their LAN address here; keep only the path.
      try { if (xaddr) mediaPath = new URL(xaddr).pathname || mediaPath; } catch { /* keep default */ }
    }

    const profRes = await c.call(mediaPath, "<trt:GetProfiles/>");
    if (!profRes.ok) return profRes.kind === "auth" ? fail("auth_failed", "ONVIF media") : fail("onvif_not_supported", profRes.detail);
    const raw = [find(profRes.doc, "Profiles")].flat().filter(Boolean).slice(0, 4);
    const profiles: OnvifProfile[] = [];
    for (const p of raw) {
      const token = p["@_token"];
      if (!token) continue;
      const vec = find(p, "VideoEncoderConfiguration");
      const res = vec ? find(vec, "Resolution") : undefined;
      const prof: OnvifProfile = {
        token: String(token).slice(0, 64), name: String(text(p.Name) ?? token).slice(0, 64),
        encoding: vec ? text(find(vec, "Encoding"))?.toUpperCase() ?? null : null,
        width: res ? num(res.Width) : null, height: res ? num(res.Height) : null,
        fps: vec ? num(find(find(vec, "RateControl") ?? {}, "FrameRateLimit")) : null,
        streamPath: null, streamPort: null,
      };
      const su = await c.call(mediaPath, `<trt:GetStreamUri><trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup><trt:ProfileToken>${xmlEscape(prof.token)}</trt:ProfileToken></trt:GetStreamUri>`);
      if (su.ok) {
        const uri = text(find(su.doc, "Uri"));
        try {
          if (uri) {
            const u = new URL(uri);
            prof.streamPath = normaliseRtspPath(`${u.pathname}${u.search}`);
            prof.streamPort = u.port ? Number(u.port) : 554;
          }
        } catch { /* ignore malformed */ }
      }
      profiles.push(prof);
    }
    const di = find(info.doc, "GetDeviceInformationResponse") ?? {};
    return {
      ok: true,
      manufacturer: text(di.Manufacturer)?.slice(0, 80) ?? null,
      model: text(di.Model)?.slice(0, 80) ?? null,
      firmware: text(di.FirmwareVersion)?.slice(0, 80) ?? null,
      profiles,
    };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") return fail("timeout", "ONVIF");
    if (code === "ECONNREFUSED" || code === "EHOSTUNREACH" || code === "ENETUNREACH") return fail("onvif_not_supported", code);
    return fail("network_error", code ?? (e as Error).message);
  }
}
