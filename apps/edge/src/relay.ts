/**
 * One ffmpeg process copying a camera stream (no re-encoding) to the Lensmon gateway.
 * Restarts with exponential backoff; reports whether it is currently publishing.
 */
import { spawn, type ChildProcess } from "node:child_process";

export type RelaySpec = { input: string; output: string; transport: "tcp" | "udp" };

export class Relay {
  private proc: ChildProcess | null = null;
  private stopped = false;
  private backoffMs = 2000;
  private startedAt = 0;
  private timer: NodeJS.Timeout | null = null;
  lastError: string | null = null;

  constructor(readonly key: string, readonly spec: RelaySpec, private ffmpeg = process.env.FFMPEG_PATH ?? "ffmpeg", private log = console) {}

  start() {
    if (this.stopped || this.proc) return;
    // -c copy: the camera's own H.264/H.265 is forwarded as-is, so the Edge box needs little CPU.
    const args = [
      "-nostdin", "-hide_banner", "-loglevel", "error",
      "-rtsp_transport", this.spec.transport, "-timeout", "10000000", "-i", this.spec.input,
      "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy",
      "-f", "rtsp", "-rtsp_transport", "tcp", this.spec.output,
    ];
    this.startedAt = Date.now();
    const p = spawn(this.ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"] });
    this.proc = p;
    let stderr = "";
    p.stderr?.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-800); });
    p.on("exit", (code) => {
      this.proc = null;
      if (this.stopped) return;
      // Never log URLs: they contain camera and device credentials.
      this.lastError = redact(stderr.trim().split("\n").pop() ?? `ffmpeg exited ${code}`);
      if (Date.now() - this.startedAt > 60_000) this.backoffMs = 2000; // it ran fine for a while
      this.log.warn(`[relay ${this.key}] stopped (${this.lastError}); retrying in ${Math.round(this.backoffMs / 1000)}s`);
      this.timer = setTimeout(() => this.start(), this.backoffMs);
      this.backoffMs = Math.min(this.backoffMs * 2, 60_000);
    });
  }

  /** True once ffmpeg has been running long enough to have connected both ends. */
  get publishing(): boolean { return !!this.proc && Date.now() - this.startedAt > 8000; }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.proc?.kill("SIGTERM");
    const p = this.proc;
    setTimeout(() => p?.kill("SIGKILL"), 3000).unref();
    this.proc = null;
  }
}

export const redact = (s: string) => s.replace(/(rtsps?:\/\/)[^@\s/]*@/g, "$1***@").slice(0, 300);
