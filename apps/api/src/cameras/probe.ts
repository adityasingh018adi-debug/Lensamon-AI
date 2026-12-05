/**
 * Camera connection test used by the wizard, the health worker and the Edge agent.
 *
 * In the cloud (direct mode) every address goes through the SSRF guard first and we connect to
 * the validated IP. On the Edge agent (inside the customer's LAN) private addresses are the
 * whole point, so the agent calls this with allowPrivate=true.
 */
import { lookup } from "node:dns/promises";
import net from "node:net";
import { checkCameraEndpoint } from "../security/ssrf.js";
import { onvifDiscover, type OnvifProfile } from "./onvif.js";
import { fail, rtspDescribe, type ProbeErrorCode, type ProbeFail } from "./rtsp.js";
import { codecSupport } from "./sdp.js";

export type ProbeInput = {
  protocol: "rtsp" | "onvif" | "nvr_channel";
  host: string;
  rtspPort: number;
  path: string | null;
  subPath?: string | null;
  onvifPort?: number | null;
  username?: string | null;
  password?: string | null;
  timeoutMs?: number;
};

export type StreamInfo = {
  path: string; codec: string | null; width: number | null; height: number | null; fps: number | null;
  codecSupport: "supported" | "limited" | "unsupported"; latencyMs: number;
};

export type ProbeStep = { step: "address" | "onvif" | "main_stream" | "sub_stream"; ok: boolean; code?: ProbeErrorCode; message?: string; detail?: string };

export type ProbeReport = {
  ok: boolean;
  code: ProbeErrorCode | null;
  message: string | null;
  address: string | null;
  rtspPort: number;
  steps: ProbeStep[];
  main: StreamInfo | null;
  sub: StreamInfo | null;
  device: { manufacturer: string | null; model: string | null; firmware: string | null; server: string | null } | null;
  onvifProfiles: OnvifProfile[];
  checkedAt: string;
};

export type ProbeOptions = {
  allowPrivate?: boolean;
  resolve?: (host: string) => Promise<string[]>;
};

const defaultResolve = async (h: string) => (await lookup(h, { all: true })).map((a) => a.address);

export async function resolveTarget(host: string, port: number, opts: ProbeOptions): Promise<{ ok: true; address: string } | ProbeFail> {
  if (opts.allowPrivate) {
    if (!/^[a-zA-Z0-9.\-:]{1,253}$/.test(host)) return fail("invalid_host");
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail("port_not_allowed");
    try {
      const addrs = net.isIP(host) ? [host] : await (opts.resolve ?? defaultResolve)(host);
      return addrs[0] ? { ok: true, address: addrs[0] } : fail("dns_failed");
    } catch { return fail("dns_failed"); }
  }
  const r = await checkCameraEndpoint(host, port, opts.resolve ?? defaultResolve);
  if (!r.ok) return fail(r.code as ProbeErrorCode);
  return { ok: true, address: r.addresses[0]! };
}

export async function probeCamera(input: ProbeInput, opts: ProbeOptions = {}): Promise<ProbeReport> {
  const report: ProbeReport = {
    ok: false, code: null, message: null, address: null, rtspPort: input.rtspPort, steps: [], main: null, sub: null,
    device: null, onvifProfiles: [], checkedAt: new Date().toISOString(),
  };
  const stop = (step: ProbeStep["step"], f: ProbeFail) => {
    report.steps.push({ step, ok: false, code: f.code, message: f.message, ...(f.detail ? { detail: f.detail } : {}) });
    report.code = f.code;
    report.message = f.message;
    return report;
  };

  let mainPath = input.path;
  let subPath = input.subPath ?? null;

  if (input.protocol === "onvif") {
    const onvifPort = input.onvifPort ?? 80;
    const target = await resolveTarget(input.host, onvifPort, opts);
    if (!target.ok) return stop("address", target);
    report.address = target.address;
    const o = await onvifDiscover({ address: target.address, port: onvifPort, hostHeader: input.host, username: input.username, password: input.password, timeoutMs: input.timeoutMs });
    if (!o.ok) return stop("onvif", o);
    report.steps.push({ step: "onvif", ok: true });
    report.onvifProfiles = o.profiles;
    report.device = { manufacturer: o.manufacturer, model: o.model, firmware: o.firmware, server: null };
    const withUri = o.profiles.filter((p) => p.streamPath);
    if (!withUri.length) return stop("onvif", fail("stream_not_found", "ONVIF returned no stream URI"));
    // Respect a path the user picked; otherwise first profile is main, second is sub.
    mainPath ??= withUri[0]!.streamPath;
    if (!input.subPath && withUri[1]) subPath = withUri[1].streamPath;
    if (withUri[0]!.streamPort && !input.path) report.rtspPort = withUri[0]!.streamPort;
  }

  if (!mainPath) return stop("main_stream", fail("invalid_url", "no stream path"));
  const target = await resolveTarget(input.host, report.rtspPort, opts);
  if (!target.ok) return stop("address", target);
  report.address = target.address;
  if (!report.steps.some((s) => s.step === "address")) report.steps.unshift({ step: "address", ok: true });

  const describe = (path: string) => rtspDescribe({
    address: target.address, port: report.rtspPort, uriHost: input.host, path,
    username: input.username, password: input.password, timeoutMs: input.timeoutMs,
  });

  const main = await describe(mainPath);
  if (!main.ok) return stop("main_stream", main);
  report.main = {
    path: mainPath, codec: main.sdp.video?.codec ?? null, width: main.sdp.width, height: main.sdp.height, fps: main.sdp.fps,
    codecSupport: codecSupport(main.sdp.video?.codec ?? null), latencyMs: main.latencyMs,
  };
  const onvifMain = report.onvifProfiles.find((p) => p.streamPath === mainPath);
  if (onvifMain) {
    report.main.width ??= onvifMain.width; report.main.height ??= onvifMain.height; report.main.fps ??= onvifMain.fps;
  }
  report.device = { manufacturer: report.device?.manufacturer ?? null, model: report.device?.model ?? null, firmware: report.device?.firmware ?? null, server: main.server };
  report.steps.push({ step: "main_stream", ok: true });

  if (subPath) {
    const sub = await describe(subPath);
    if (sub.ok) {
      report.sub = {
        path: subPath, codec: sub.sdp.video?.codec ?? null, width: sub.sdp.width, height: sub.sdp.height, fps: sub.sdp.fps,
        codecSupport: codecSupport(sub.sdp.video?.codec ?? null), latencyMs: sub.latencyMs,
      };
      report.steps.push({ step: "sub_stream", ok: true });
    } else {
      // A missing sub-stream is not fatal: the main stream is used everywhere instead.
      report.steps.push({ step: "sub_stream", ok: false, code: sub.code, message: sub.message });
    }
  }

  if (report.main.codecSupport === "unsupported") {
    report.code = "unsupported_codec";
    report.message = `${fail("unsupported_codec").message} (camera sends ${report.main.codec ?? "an unknown format"})`;
    return report;
  }
  report.ok = true;
  return report;
}
