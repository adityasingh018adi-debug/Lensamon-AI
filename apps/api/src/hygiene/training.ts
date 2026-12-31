/** Training photos for the staff clothing module (cap, hairnet, mask, gloves, uniform, shoes): people cut out of a camera picture. */
import { spawn } from "node:child_process";
import type { Detection } from "../ai/check.js";

export const LABELS = ["yes", "no", "not_visible"] as const;
export const ITEMS = ["cap", "hairnet", "mask", "gloves", "uniform", "shoes"] as const;
/** Photos with and without each item needed before a first test model is worth training (measured: docs/05-ppe-and-hygiene-plan.md). */
export const FIRST_MODEL = 100;
/** Collecting stops here; more photos of the same kitchen add little. */
export const MAX_SAMPLES = 3000;
export const MAX_UNLABELLED = 600;
/** Training photos are deleted after this many days, marked or not. */
export const KEEP_DAYS = 180;
/** A shorter person has a head too small to judge a hairnet (docs/ai-labelling-guide.md). */
export const MIN_PERSON_PX = 240;
const MAX_PER_PICTURE = 4;

/** Width and height from a JPEG's frame header. */
export function jpegSize(b: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1]!;
    if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

export type Crop = { x: number; y: number; w: number; h: number; personPx: number };

/** People big enough to judge, whose head is not cut off by the top of the picture. */
export function pickPeople(dets: Detection[], size: { width: number; height: number }): { crops: Crop[]; tooSmall: number } {
  const people = dets.filter((d) => d.label === "person" && d.confidence >= 0.5);
  const crops: Crop[] = [];
  let tooSmall = 0;
  for (const { box } of [...people].sort((a, b) => (b.box[3] - b.box[1]) - (a.box[3] - a.box[1]))) {
    const personPx = Math.round((box[3] - box[1]) * size.height);
    if (personPx < MIN_PERSON_PX) { tooSmall++; continue; }
    if (box[1] <= 0.005 || crops.length >= MAX_PER_PICTURE) continue;
    const pw = (box[2] - box[0]) * 0.1, ph = (box[3] - box[1]) * 0.08;
    const x1 = Math.max(0, box[0] - pw), y1 = Math.max(0, box[1] - ph), x2 = Math.min(1, box[2] + pw), y2 = Math.min(1, box[3] + ph);
    const x = Math.floor(x1 * size.width), y = Math.floor(y1 * size.height);
    crops.push({ x, y, w: Math.floor(x2 * size.width) - x, h: Math.floor(y2 * size.height) - y, personPx });
  }
  return { crops, tooSmall };
}

export type CropJpeg = (jpeg: Buffer, c: Crop) => Promise<Buffer>;

/** Cuts one person out of a JPEG with ffmpeg (already in the image for camera photos). */
export const cropJpeg: CropJpeg = (jpeg, c) => new Promise((resolve, reject) => {
  const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-threads", "1", "-f", "mjpeg", "-i", "pipe:0", "-frames:v", "1",
    "-vf", `crop=${c.w}:${c.h}:${c.x}:${c.y}`, "-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe", "-"],
  { stdio: ["pipe", "pipe", "ignore"], env: { PATH: process.env.PATH } });
  const out: Buffer[] = [];
  const timer = setTimeout(() => p.kill("SIGKILL"), 10_000);
  p.stdout.on("data", (b: Buffer) => out.push(b));
  p.stdin.on("error", () => {}); // ffmpeg may close its input early; the exit check below decides
  p.on("error", (e) => { clearTimeout(timer); reject(e); });
  p.on("close", (code) => {
    clearTimeout(timer);
    const r = Buffer.concat(out);
    if (code === 0 && r.length > 200 && r[0] === 0xff && r[1] === 0xd8) resolve(r); else reject(new Error("the photo could not be cut"));
  });
  p.stdin.end(jpeg);
});
