/**
 * LAB ONLY. Starts a simulated password-protected IP camera for tests: a MediaMTX instance fed
 * by an ffmpeg-generated test pattern. Never used by the product; skipped when the binaries are
 * not installed (set MEDIAMTX_BIN, or put mediamtx and ffmpeg on PATH).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const LAB_USER = "admin";
export const LAB_PASS = "Cam-Lab-Pass-1";

export const mediamtxBin = process.env.MEDIAMTX_BIN ?? "mediamtx";
export const labAvailable =
  spawnSync(mediamtxBin, ["--version"]).status === 0 && spawnSync("ffmpeg", ["-version"]).status === 0;

export async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
  });
}

export async function waitFor(fn: () => Promise<boolean>, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("timed out waiting for lab");
}

export type Lab = { port: number; stop: () => void; procs: ChildProcess[] };

/** Camera simulator on a random port with /Streaming/Channels/101 (720p) and /102 (360p). */
export async function startCameraSim(): Promise<Lab> {
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "lensmon-lab-"));
  const cfg = join(dir, "camera-sim.yml");
  writeFileSync(cfg, `logLevel: error
rtspAddress: 127.0.0.1:${port}
rtspTransports: [tcp]
rtmp: false
hls: false
webrtc: false
srt: false
moq: false
api: false
authMethod: internal
authInternalUsers:
  - user: labpublisher
    pass: lab-publish-only
    ips: ["127.0.0.1"]
    permissions: [{action: publish}]
  - user: ${LAB_USER}
    pass: ${LAB_PASS}
    permissions: [{action: read}]
paths:
  all_others:
`);
  const procs: ChildProcess[] = [spawn(mediamtxBin, [cfg], { stdio: "ignore" })];
  await waitFor(() => new Promise((res) => { const s = net.connect(port, "127.0.0.1", () => { s.destroy(); res(true); }); s.on("error", () => res(false)); }));
  for (const [ch, size, rate] of [["101", "1280x720", 15], ["102", "640x360", 10]] as const) {
    procs.push(spawn("ffmpeg", ["-nostdin", "-loglevel", "error", "-re", "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=${rate}`,
      "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-g", String(rate * 2), "-pix_fmt", "yuv420p",
      "-f", "rtsp", "-rtsp_transport", "tcp", `rtsp://labpublisher:lab-publish-only@127.0.0.1:${port}/Streaming/Channels/${ch}`], { stdio: "ignore" }));
  }
  return { port, procs, stop: () => procs.forEach((p) => p.kill("SIGKILL")) };
}
