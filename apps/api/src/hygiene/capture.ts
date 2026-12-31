/** Takes one still photo from a stream on the media gateway with ffmpeg. */
import { spawn } from "node:child_process";

export type Grab = (url: string, timeoutMs: number) => Promise<Buffer>;
export const MAX_PHOTO = 1_900_000;

export const grabFrame: Grab = (url, timeoutMs) => new Promise((resolve, reject) => {
  const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-rtsp_transport", "tcp", "-timeout", "10000000",
    // Key frames only: the first frame after joining mid-stream would otherwise be grey or smeared.
    // One decoder thread keeps memory low: cameras may send 4K and the worker container has a memory limit.
    "-threads", "1", "-skip_frame", "nokey", "-i", url, "-an", "-frames:v", "1", "-vf", "scale='min(1920,iw)':-2", "-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe", "-"],
  // ffmpeg gets no environment beyond PATH, so none of the server's secrets.
  { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH } });
  const out: Buffer[] = [];
  let size = 0, err = "";
  const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
  p.stdout.on("data", (b: Buffer) => { size += b.length; if (size > MAX_PHOTO) p.kill("SIGKILL"); else out.push(b); });
  p.stderr.on("data", (b: Buffer) => { err = (err + b.toString()).slice(-600); });
  p.on("error", (e) => { clearTimeout(timer); reject(e); });
  p.on("close", () => {
    clearTimeout(timer);
    const jpg = Buffer.concat(out);
    if (size <= MAX_PHOTO && jpg.length > 1000 && jpg[0] === 0xff && jpg[1] === 0xd8 && jpg.at(-2) === 0xff && jpg.at(-1) === 0xd9) return resolve(jpg);
    // The address holds the gateway login, so it never reaches a log or the database.
    reject(new Error((err.trim().split("\n").pop() || "no picture received in time").replace(/(rtsps?:\/\/)[^@\s/]*@/g, "$1***@")));
  });
});
