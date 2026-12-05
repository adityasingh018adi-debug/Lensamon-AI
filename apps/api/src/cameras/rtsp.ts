/**
 * Small RTSP client used to test a camera: OPTIONS + DESCRIBE with Basic/Digest auth.
 * It connects to an IP address that has already passed the SSRF check (no second DNS lookup),
 * never logs credentials, and maps every failure to a clear error code for the wizard.
 */
import net from "node:net";
import { DigestState, parseChallenges } from "./digest.js";
import { parseSdp, type SdpInfo } from "./sdp.js";

export type ProbeErrorCode =
  | "invalid_url" | "invalid_host" | "port_not_allowed" | "dns_failed" | "private_address"
  | "unreachable" | "timeout" | "not_rtsp" | "auth_failed" | "stream_not_found" | "no_video"
  | "unsupported_codec" | "camera_error" | "network_error" | "onvif_not_supported" | "edge_offline";

export const PROBE_MESSAGES: Record<ProbeErrorCode, string> = {
  invalid_url: "The stream address is not valid.",
  invalid_host: "The camera address contains invalid characters.",
  port_not_allowed: "That port is not allowed for camera connections.",
  dns_failed: "The camera host name could not be found.",
  private_address: "This is a private network address. Cameras on a local network must be connected through a Lensmon Edge device.",
  unreachable: "The camera could not be reached. Check the address, port, port forwarding and that the camera is powered on.",
  timeout: "The camera did not respond in time.",
  not_rtsp: "Something answered on that port, but it is not an RTSP video service. Check the port number.",
  auth_failed: "The camera rejected the username or password.",
  stream_not_found: "The camera was reached, but the stream path was not found. Check the channel or stream path.",
  no_video: "The stream has no video track.",
  unsupported_codec: "The camera's video format cannot be played in a browser. Set the camera to H.264.",
  camera_error: "The camera returned an error.",
  network_error: "The connection to the camera was interrupted.",
  onvif_not_supported: "ONVIF did not respond on that port. Enable ONVIF on the camera or enter the RTSP path manually.",
  edge_offline: "The Edge device for this camera is offline.",
};

export type RtspResponse = { status: number; reason: string; headers: Map<string, string[]>; body: string };

export type RtspProbeOk = { ok: true; latencyMs: number; sdp: SdpInfo; server: string | null };
export type ProbeFail = { ok: false; code: ProbeErrorCode; message: string; latencyMs?: number; detail?: string };
export type RtspProbeResult = RtspProbeOk | ProbeFail;

export const fail = (code: ProbeErrorCode, detail?: string, latencyMs?: number): ProbeFail =>
  ({ ok: false, code, message: PROBE_MESSAGES[code], ...(detail ? { detail } : {}), ...(latencyMs !== undefined ? { latencyMs } : {}) });

export type RtspTarget = {
  address: string;       // already-validated IP to connect to
  port: number;
  uriHost: string;       // host name as the user entered it (used in the request URI)
  path: string;          // "/..." including any query string
  username?: string | null;
  password?: string | null;
  timeoutMs?: number;
};

export function rtspUri(host: string, port: number, path: string): string {
  const h = net.isIPv6(host) ? `[${host}]` : host;
  return `rtsp://${h}:${port}${path.startsWith("/") ? path : `/${path}`}`;
}

class Conn {
  private buf = Buffer.alloc(0);
  private waiters: Array<() => void> = [];
  private closedErr: Error | null = null;
  private cseq = 0;

  constructor(private sock: net.Socket) {
    sock.on("data", (d: Buffer) => { this.buf = Buffer.concat([this.buf, d]); if (this.buf.length > 256 * 1024) sock.destroy(new Error("response too large")); this.wake(); });
    sock.on("error", (e) => { this.closedErr = e; this.wake(); });
    sock.on("close", () => { this.closedErr ??= new Error("closed"); this.wake(); });
  }
  private wake() { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); }

  async request(method: string, uri: string, headers: Record<string, string>): Promise<RtspResponse> {
    const lines = [`${method} ${uri} RTSP/1.0`, `CSeq: ${++this.cseq}`, "User-Agent: LensmonAI-Probe/1.0",
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)];
    this.sock.write(lines.join("\r\n") + "\r\n\r\n");
    for (;;) {
      const res = this.tryParse();
      if (res) return res;
      if (this.closedErr) throw this.closedErr;
      await new Promise<void>((r) => this.waiters.push(r));
    }
  }

  private tryParse(): RtspResponse | null {
    const end = this.buf.indexOf("\r\n\r\n");
    if (end < 0) {
      if (this.buf.length >= 5 && !this.buf.subarray(0, 5).toString("latin1").startsWith("RTSP/")) throw new NotRtsp();
      return null;
    }
    const head = this.buf.subarray(0, end).toString("latin1").split("\r\n");
    const m = head[0]!.match(/^RTSP\/1\.\d\s+(\d{3})\s*(.*)$/);
    if (!m) throw new NotRtsp();
    const headers = new Map<string, string[]>();
    for (const l of head.slice(1)) {
      const i = l.indexOf(":");
      if (i <= 0) continue;
      const k = l.slice(0, i).trim().toLowerCase();
      headers.set(k, [...(headers.get(k) ?? []), l.slice(i + 1).trim()]);
    }
    const len = Number(headers.get("content-length")?.[0] ?? 0);
    if (!Number.isFinite(len) || len < 0 || len > 128 * 1024) throw new NotRtsp();
    if (this.buf.length < end + 4 + len) return null;
    const body = this.buf.subarray(end + 4, end + 4 + len).toString("utf8");
    this.buf = this.buf.subarray(end + 4 + len);
    return { status: Number(m[1]), reason: m[2] ?? "", headers, body };
  }
}

class NotRtsp extends Error {}

function connect(address: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: address, port });
    const t = setTimeout(() => { sock.destroy(); reject(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })); }, timeoutMs);
    sock.once("connect", () => { clearTimeout(t); resolve(sock); });
    sock.once("error", (e) => { clearTimeout(t); reject(e); });
  });
}

export async function rtspDescribe(t: RtspTarget): Promise<RtspProbeResult> {
  const timeoutMs = t.timeoutMs ?? 8000;
  const started = Date.now();
  let sock: net.Socket;
  try {
    sock = await connect(t.address, t.port, timeoutMs);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return fail(code === "ETIMEDOUT" ? "timeout" : "unreachable", code);
  }
  const latencyMs = Date.now() - started;
  const timer = setTimeout(() => sock.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })), timeoutMs);
  const conn = new Conn(sock);
  const uri = rtspUri(t.uriHost, t.port, t.path);
  let replied = false;
  try {
    const opts = await conn.request("OPTIONS", uri, {});
    replied = true;
    let auth: DigestState | null = null;
    const describe = () => conn.request("DESCRIBE", uri, { Accept: "application/sdp", ...(auth ? { Authorization: auth.header("DESCRIBE", uri) } : {}) });
    // Some cameras already demand auth on OPTIONS; either way DESCRIBE decides.
    let res = await describe();
    if (res.status === 401) {
      const challenge = parseChallenges(res.headers.get("www-authenticate") ?? [])[0];
      if (!challenge || !t.username) return fail("auth_failed", t.username ? "no supported challenge" : "credentials required", latencyMs);
      auth = new DigestState(challenge, t.username, t.password ?? "");
      res = await describe();
      if (res.status === 401) return fail("auth_failed", undefined, latencyMs);
    }
    if (res.status === 404 || res.status === 400 && /not found|stream/i.test(res.reason)) return fail("stream_not_found", `${res.status} ${res.reason}`, latencyMs);
    if (res.status === 403) return fail("auth_failed", "403 Forbidden", latencyMs);
    if (res.status !== 200) return fail("camera_error", `${res.status} ${res.reason}`, latencyMs);
    const sdp = parseSdp(res.body);
    if (!sdp.video) return fail("no_video", undefined, latencyMs);
    const server = (res.headers.get("server") ?? opts.headers.get("server"))?.[0] ?? null;
    return { ok: true, latencyMs, sdp, server: server ? server.slice(0, 120) : null };
  } catch (e) {
    // Hung up without a single RTSP reply: some other service owns this port.
    if (e instanceof NotRtsp || (!replied && ((e as Error).message === "closed" || (e as NodeJS.ErrnoException).code === "ECONNRESET"))) {
      return fail("not_rtsp", undefined, latencyMs);
    }
    const code = (e as NodeJS.ErrnoException).code;
    return fail(code === "ETIMEDOUT" ? "timeout" : "network_error", code, latencyMs);
  } finally {
    clearTimeout(timer);
    sock.destroy();
  }
}
