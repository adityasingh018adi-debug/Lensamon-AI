/**
 * Real network tests for the camera connection code: RTSP against a simulated camera, ONVIF
 * against a local SOAP fixture, plus unit tests for the parsers and playback tokens.
 */
import { createHash } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { probeCamera } from "../src/cameras/probe.js";
import { onvifDiscover } from "../src/cameras/onvif.js";
import { parseChallenges, DigestState } from "../src/cameras/digest.js";
import { h264Resolution, parseSdp } from "../src/cameras/sdp.js";
import { applyTemplate, normaliseRtspPath, parseRtspUrl } from "../src/cameras/templates.js";
import { nextStatus } from "../src/cameras/service.js";
import { signPlayback, verifyPlayback } from "../src/media/tokens.js";
import { parseStreamPath } from "../src/media/gateway.js";
import { LAB_PASS, LAB_USER, labAvailable, startCameraSim, waitFor, type Lab } from "./lab.js";

describe.skipIf(!labAvailable)("RTSP probe against a simulated camera", () => {
  let lab: Lab;
  const base = () => ({ protocol: "rtsp" as const, host: "127.0.0.1", rtspPort: lab.port, path: "/Streaming/Channels/101", subPath: "/Streaming/Channels/102", timeoutMs: 4000 });
  const lan = { allowPrivate: true };

  beforeAll(async () => {
    lab = await startCameraSim();
    await waitFor(async () => (await probeCamera({ ...base(), username: LAB_USER, password: LAB_PASS }, lan)).ok, 20000);
  }, 30000);
  afterAll(() => lab?.stop());

  it("connects with digest auth and reads codec and resolution of both streams", async () => {
    const r = await probeCamera({ ...base(), username: LAB_USER, password: LAB_PASS }, lan);
    expect(r.ok).toBe(true);
    expect(r.main).toMatchObject({ codec: "H264", width: 1280, height: 720, codecSupport: "supported" });
    expect(r.sub).toMatchObject({ codec: "H264", width: 640, height: 360 });
    expect(r.steps.map((s) => s.step)).toEqual(["address", "main_stream", "sub_stream"]);
  });

  it("reports each failure with a clear code", async () => {
    expect((await probeCamera({ ...base(), username: LAB_USER, password: "wrong" }, lan)).code).toBe("auth_failed");
    expect((await probeCamera({ ...base() }, lan)).code).toBe("auth_failed");
    expect((await probeCamera({ ...base(), path: "/nope", username: LAB_USER, password: LAB_PASS }, lan)).code).toBe("stream_not_found");
    const closed = await new Promise<number>((res) => { const s = net.createServer().listen(0, () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
    expect((await probeCamera({ ...base(), rtspPort: closed }, lan)).code).toBe("unreachable");
  });

  it("detects a port that is open but is not RTSP", async () => {
    const srv = http.createServer((_q, r) => r.end("hello")).listen(0);
    await new Promise((r) => srv.once("listening", r));
    const port = (srv.address() as net.AddressInfo).port;
    const r = await probeCamera({ ...base(), rtspPort: port }, lan);
    srv.close();
    expect(r.code).toBe("not_rtsp");
  });

  it("keeps the main stream when only the sub-stream is missing", async () => {
    const r = await probeCamera({ ...base(), subPath: "/Streaming/Channels/199", username: LAB_USER, password: LAB_PASS }, lan);
    expect(r.ok).toBe(true);
    expect(r.sub).toBeNull();
    expect(r.steps.find((s) => s.step === "sub_stream")).toMatchObject({ ok: false, code: "stream_not_found" });
  });

  it("refuses the same local camera from the cloud (SSRF guard)", async () => {
    const r = await probeCamera({ ...base(), rtspPort: 554, username: LAB_USER, password: LAB_PASS });
    expect(r.code).toBe("private_address");
    expect(r.steps).toEqual([expect.objectContaining({ step: "address", ok: false })]);
  });
});

// ---------------------------------------------------------------------------------------------
// ONVIF fixture: verifies the WS-Security digest and runs its clock two hours fast, like many
// real cameras, so the client must sync time before authenticating.
// ---------------------------------------------------------------------------------------------
describe("ONVIF discovery", () => {
  const SKEW_MS = 2 * 3600_000;
  let srv: http.Server;
  let port = 0;
  const env = (body: string) => `<?xml version="1.0"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><s:Body>${body}</s:Body></s:Envelope>`;
  const fault = env(`<s:Fault><s:Code><s:Value>s:Sender</s:Value><s:Subcode><s:Value>ter:NotAuthorized</s:Value></s:Subcode></s:Code></s:Fault>`);

  function authorised(xml: string): boolean {
    const user = xml.match(/<Username>([^<]*)</)?.[1];
    const pwd = xml.match(/<Password[^>]*>([^<]*)</)?.[1];
    const nonce = xml.match(/<Nonce[^>]*>([^<]*)</)?.[1];
    const created = xml.match(/<Created[^>]*>([^<]*)</)?.[1];
    if (!user || !pwd || !nonce || !created) return false;
    if (Math.abs(new Date(created).getTime() - (Date.now() + SKEW_MS)) > 5 * 60_000) return false;
    const expect = createHash("sha1").update(Buffer.concat([Buffer.from(nonce, "base64"), Buffer.from(created), Buffer.from("onvif-pass")])).digest("base64");
    return user === "operator" && pwd === expect;
  }

  beforeAll(async () => {
    srv = http.createServer((req, res) => {
      let xml = "";
      req.on("data", (c) => (xml += c));
      req.on("end", () => {
        res.setHeader("Content-Type", "application/soap+xml");
        if (xml.includes("GetSystemDateAndTime")) {
          const d = new Date(Date.now() + SKEW_MS);
          return res.end(env(`<tds:GetSystemDateAndTimeResponse><tds:SystemDateAndTime><tt:UTCDateTime><tt:Time><tt:Hour>${d.getUTCHours()}</tt:Hour><tt:Minute>${d.getUTCMinutes()}</tt:Minute><tt:Second>${d.getUTCSeconds()}</tt:Second></tt:Time><tt:Date><tt:Year>${d.getUTCFullYear()}</tt:Year><tt:Month>${d.getUTCMonth() + 1}</tt:Month><tt:Day>${d.getUTCDate()}</tt:Day></tt:Date></tt:UTCDateTime></tds:SystemDateAndTime></tds:GetSystemDateAndTimeResponse>`));
        }
        if (!authorised(xml)) { res.statusCode = 400; return res.end(fault); }
        if (xml.includes("GetDeviceInformation")) return res.end(env(`<tds:GetDeviceInformationResponse><tds:Manufacturer>LabCam</tds:Manufacturer><tds:Model>LC-200</tds:Model><tds:FirmwareVersion>1.2.3</tds:FirmwareVersion></tds:GetDeviceInformationResponse>`));
        if (xml.includes("GetCapabilities")) return res.end(env(`<tds:GetCapabilitiesResponse><tds:Capabilities><tt:Media><tt:XAddr>http://192.168.1.64/onvif/Media</tt:XAddr></tt:Media></tds:Capabilities></tds:GetCapabilitiesResponse>`));
        if (req.url === "/onvif/Media" && xml.includes("GetProfiles")) return res.end(env(`<trt:GetProfilesResponse>
          <trt:Profiles token="prof_main"><tt:Name>Main</tt:Name><tt:VideoEncoderConfiguration><tt:Encoding>H264</tt:Encoding><tt:Resolution><tt:Width>2560</tt:Width><tt:Height>1440</tt:Height></tt:Resolution><tt:RateControl><tt:FrameRateLimit>20</tt:FrameRateLimit></tt:RateControl></tt:VideoEncoderConfiguration></trt:Profiles>
          <trt:Profiles token="prof_sub"><tt:Name>Sub</tt:Name><tt:VideoEncoderConfiguration><tt:Encoding>H264</tt:Encoding><tt:Resolution><tt:Width>640</tt:Width><tt:Height>360</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration></trt:Profiles>
          </trt:GetProfilesResponse>`));
        if (req.url === "/onvif/Media" && xml.includes("GetStreamUri")) {
          const sub = xml.includes("prof_sub");
          return res.end(env(`<trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>rtsp://192.168.1.64:554/Streaming/Channels/${sub ? "102" : "101"}?transportmode=unicast</tt:Uri></trt:MediaUri></trt:GetStreamUriResponse>`));
        }
        res.statusCode = 404; res.end();
      });
    }).listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    port = (srv.address() as net.AddressInfo).port;
  });
  afterAll(() => srv.close());

  it("syncs to the camera clock, authenticates and returns profiles with stream paths", async () => {
    const r = await onvifDiscover({ address: "127.0.0.1", port, hostHeader: "cam.example.com", username: "operator", password: "onvif-pass" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r).toMatchObject({ manufacturer: "LabCam", model: "LC-200", firmware: "1.2.3" });
    expect(r.profiles).toEqual([
      expect.objectContaining({ token: "prof_main", width: 2560, height: 1440, fps: 20, encoding: "H264", streamPath: "/Streaming/Channels/101?transportmode=unicast", streamPort: 554 }),
      expect.objectContaining({ token: "prof_sub", width: 640, height: 360, streamPath: "/Streaming/Channels/102?transportmode=unicast" }),
    ]);
  });

  it("reports a wrong password as auth_failed and a non-ONVIF port as not supported", async () => {
    expect(await onvifDiscover({ address: "127.0.0.1", port, hostHeader: "x", username: "operator", password: "bad" })).toMatchObject({ ok: false, code: "auth_failed" });
    const other = http.createServer((_q, r) => { r.statusCode = 404; r.end("nope"); }).listen(0, "127.0.0.1");
    await new Promise((r) => other.once("listening", r));
    const res = await onvifDiscover({ address: "127.0.0.1", port: (other.address() as net.AddressInfo).port, hostHeader: "x", username: "u", password: "p" });
    other.close();
    expect(res).toMatchObject({ ok: false, code: "onvif_not_supported" });
  });
});

describe("parsers and helpers", () => {
  it("parses digest challenges and computes RFC 2617 responses", () => {
    const [ch] = parseChallenges(['Basic realm="x"', 'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"']);
    expect(ch!.scheme).toBe("digest");
    const h = new DigestState({ scheme: "digest", params: { realm: "testrealm@host.com", nonce: "dcd98b7102dd2f0e8b11d0f600bfb0c093" } }, "Mufasa", "Circle Of Life").header("GET", "/dir/index.html");
    // No-qop answer, cross-checked with an independent implementation (Python hashlib).
    expect(h).toContain('response="670fd8c2df070c60b045671b8b24ff02"');
  });

  it("reads H.264 resolution from SPS, including cropping (1080p)", () => {
    expect(h264Resolution(Buffer.from("Z2QAKKzZQHgCJ+XARAAAAwAEAAADAPA8YMZY", "base64"))).toEqual({ width: 1920, height: 1080 });
    const sdp = parseSdp("v=0\r\nm=audio 0 RTP/AVP 0\r\na=rtpmap:0 PCMU/8000\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H265/90000\r\na=framerate:25\r\n");
    expect(sdp.video).toMatchObject({ codec: "H265" });
    expect(sdp.fps).toBe(25);
    expect(parseSdp("v=0\r\nm=audio 0 RTP/AVP 0\r\n").video).toBeNull();
  });

  it("builds vendor paths and rejects unsafe ones", () => {
    expect(applyTemplate("hikvision", 4)).toEqual({ main: "/Streaming/Channels/401", sub: "/Streaming/Channels/402", port: 554 });
    expect(applyTemplate("dahua", 2)?.main).toBe("/cam/realmonitor?channel=2&subtype=0");
    expect(normaliseRtspPath("live/ch1")).toBe("/live/ch1");
    for (const bad of ["/a b", "/user:pw@host", "//evil", "/x\u0000"]) expect(normaliseRtspPath(bad)).toBeNull();
    expect(parseRtspUrl("rtsp://ad%40min:p%2Fw@cam.example.com:8554/stream1?x=1")).toEqual({ host: "cam.example.com", port: 8554, path: "/stream1?x=1", username: "ad@min", password: "p/w" });
  });

  it("applies health status rules", () => {
    expect(nextStatus({ ok: true, code: null }, 3, 0)).toMatchObject({ status: "online", streak: 0 });
    expect(nextStatus({ ok: true, code: null }, 0, 2).status).toBe("unstable");
    expect(nextStatus({ ok: false, code: "timeout" }, 0, 1)).toMatchObject({ status: "unstable", streak: 1 });
    expect(nextStatus({ ok: false, code: "timeout" }, 1, 2)).toMatchObject({ status: "offline", streak: 2 });
    expect(nextStatus({ ok: false, code: "auth_failed" }, 0, 1).status).toBe("auth_failed");
    expect(nextStatus({ ok: false, code: "no_video" }, 0, 1).status).toBe("error");
  });

  it("signs playback tokens bound to one path and a start window", () => {
    const now = 1_800_000_000;
    const { token } = signPlayback("s".repeat(32), { path: "cam/abc/main", userId: "u", tenantId: "t" }, now);
    expect(verifyPlayback("s".repeat(32), token, "cam/abc/main", now + 60)).toMatchObject({ u: "u", t: "t" });
    expect(verifyPlayback("s".repeat(32), token, "cam/abc/main", now + 121)).toBeNull();
    expect(verifyPlayback("s".repeat(32), token, "cam/abc/sub", now)).toBeNull();
    expect(verifyPlayback("x".repeat(32), token, "cam/abc/main", now)).toBeNull();
    const [v, body, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), exp: now + 9999 })).toString("base64url");
    expect(verifyPlayback("s".repeat(32), `${v}.${forged}.${sig}`, "cam/abc/main", now)).toBeNull();
  });

  it("accepts only well-formed gateway paths", () => {
    expect(parseStreamPath("cam/0b6f1f5e-1c1a-4a7b-9c55-2d1f0e9a7b10/main")).toEqual({ cameraId: "0b6f1f5e-1c1a-4a7b-9c55-2d1f0e9a7b10", kind: "main" });
    for (const p of ["cam/x/main", "cam/0b6f1f5e-1c1a-4a7b-9c55-2d1f0e9a7b10/hd", "../cam/0b6f1f5e-1c1a-4a7b-9c55-2d1f0e9a7b10/main"]) expect(parseStreamPath(p)).toBeNull();
  });
});
