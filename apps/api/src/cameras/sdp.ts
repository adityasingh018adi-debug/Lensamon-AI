/** Minimal SDP reader: which media tracks a camera offers, their codecs, and (for H.264) the resolution. */

export type SdpTrack = { media: string; codec: string | null; clockRate: number | null; fmtp: string | null };
export type SdpInfo = { tracks: SdpTrack[]; video: SdpTrack | null; width: number | null; height: number | null; fps: number | null };

export function parseSdp(sdp: string): SdpInfo {
  const tracks: SdpTrack[] = [];
  let cur: (SdpTrack & { pts: string[] }) | null = null;
  let fps: number | null = null;
  for (const line of sdp.split(/\r?\n/)) {
    if (line.startsWith("m=")) {
      const [media, , , ...pts] = line.slice(2).trim().split(/\s+/);
      cur = { media: media ?? "", codec: null, clockRate: null, fmtp: null, pts };
      tracks.push(cur);
    } else if (cur && line.startsWith("a=rtpmap:")) {
      const m = line.match(/^a=rtpmap:(\d+)\s+([\w.-]+)\/(\d+)/);
      if (m && cur.pts.includes(m[1]!) && !cur.codec) {
        cur.codec = m[2]!.toUpperCase();
        cur.clockRate = Number(m[3]);
      }
    } else if (cur && line.startsWith("a=fmtp:") && !cur.fmtp) {
      cur.fmtp = line.slice(line.indexOf(" ") + 1);
    } else if (cur?.media === "video" && line.startsWith("a=framerate:")) {
      const v = Number(line.slice(12));
      if (Number.isFinite(v) && v > 0 && v <= 240) fps = v;
    }
  }
  const clean = tracks.map(({ media, codec, clockRate, fmtp }) => ({ media, codec, clockRate, fmtp }));
  const video = clean.find((t) => t.media === "video") ?? null;
  let width: number | null = null, height: number | null = null;
  if (video?.codec === "H264" && video.fmtp) {
    const sps = video.fmtp.match(/sprop-parameter-sets=([^,;\s]+)/)?.[1];
    if (sps) {
      const dims = h264Resolution(Buffer.from(sps, "base64"));
      if (dims) ({ width, height } = dims);
    }
  }
  return { tracks: clean, video, width, height, fps };
}

/** Video codecs the browser player can show via WebRTC. H.265 plays only in some browsers. */
export function codecSupport(codec: string | null): "supported" | "limited" | "unsupported" {
  if (!codec) return "unsupported";
  if (codec === "H264" || codec === "VP8" || codec === "VP9" || codec === "AV1") return "supported";
  if (codec === "H265") return "limited";
  return "unsupported";
}

// ---------------------------------------------------------------------------------------------
// H.264 SPS parsing (ITU-T H.264 7.3.2.1.1), just far enough to read the frame size.
// ---------------------------------------------------------------------------------------------
class Bits {
  private pos = 0;
  constructor(private buf: Buffer) {}
  bit(): number {
    if (this.pos >= this.buf.length * 8) throw new Error("eof");
    const b = (this.buf[this.pos >> 3]! >> (7 - (this.pos & 7))) & 1;
    this.pos++;
    return b;
  }
  bits(n: number): number { let v = 0; for (let i = 0; i < n; i++) v = v * 2 + this.bit(); return v; }
  ue(): number { let zeros = 0; while (this.bit() === 0) { if (++zeros > 31) throw new Error("bad ue"); } return 2 ** zeros - 1 + this.bits(zeros); }
  se(): number { const k = this.ue(); return k % 2 ? (k + 1) / 2 : -k / 2; }
}

function unescapeRbsp(nal: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < nal.length; i++) {
    if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) continue;
    out.push(nal[i]!);
  }
  return Buffer.from(out);
}

export function h264Resolution(spsNal: Buffer): { width: number; height: number } | null {
  try {
    if ((spsNal[0]! & 0x1f) !== 7) return null;
    const r = new Bits(unescapeRbsp(spsNal.subarray(1)));
    const profile = r.bits(8);
    r.bits(16); // constraint flags + level
    r.ue(); // sps id
    let chromaFormat = 1;
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
      chromaFormat = r.ue();
      if (chromaFormat === 3) r.bit();
      r.ue(); r.ue(); r.bit();
      if (r.bit()) {
        for (let i = 0; i < (chromaFormat !== 3 ? 8 : 12); i++) {
          if (r.bit()) {
            let last = 8, next = 8;
            for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
              if (next !== 0) next = (last + r.se() + 256) % 256;
              last = next === 0 ? last : next;
            }
          }
        }
      }
    }
    r.ue(); // log2_max_frame_num
    const pocType = r.ue();
    if (pocType === 0) r.ue();
    else if (pocType === 1) { r.bit(); r.se(); r.se(); const n = r.ue(); for (let i = 0; i < n; i++) r.se(); }
    r.ue(); r.bit();
    const wMbs = r.ue() + 1;
    const hMapUnits = r.ue() + 1;
    const frameMbsOnly = r.bit();
    if (!frameMbsOnly) r.bit();
    r.bit();
    let cl = 0, cr = 0, ct = 0, cb = 0;
    if (r.bit()) { cl = r.ue(); cr = r.ue(); ct = r.ue(); cb = r.ue(); }
    const cropX = chromaFormat === 0 ? 1 : 2;
    const cropY = (chromaFormat === 1 ? 2 : 1) * (2 - frameMbsOnly);
    const width = wMbs * 16 - (cl + cr) * cropX;
    const height = (2 - frameMbsOnly) * hMapUnits * 16 - (ct + cb) * cropY;
    return width > 0 && height > 0 && width <= 16384 && height <= 16384 ? { width, height } : null;
  } catch {
    return null;
  }
}
