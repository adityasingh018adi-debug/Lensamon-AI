/** Connection quality of one live video, measured in this browser from WebRTC statistics. */
export type StreamStats = {
  quality: "good" | "fair" | "poor" | "frozen";
  kbps: number; fps: number; lossPct: number; delayMs: number | null; width: number; height: number; codec: string | null;
};
export type Sample = { at: number; bytes: number; frames: number; received: number; lost: number };

export function rate(prev: Sample, now: Sample, delayMs: number | null): Pick<StreamStats, "quality" | "kbps" | "fps" | "lossPct" | "delayMs"> {
  const s = Math.max(0.001, (now.at - prev.at) / 1000);
  const fps = Math.max(0, (now.frames - prev.frames) / s), kbps = Math.max(0, ((now.bytes - prev.bytes) * 8) / 1000 / s);
  const lost = Math.max(0, now.lost - prev.lost), got = Math.max(0, now.received - prev.received);
  const lossPct = lost + got ? (100 * lost) / (lost + got) : 0;
  // Frame rate alone is not judged: many cameras are set to a low rate on purpose.
  const quality = now.frames <= prev.frames ? "frozen" : lossPct >= 5 || (delayMs ?? 0) > 800 ? "poor" : lossPct >= 1 || (delayMs ?? 0) > 300 ? "fair" : "good";
  return { quality, kbps: Math.round(kbps), fps: Math.round(fps), lossPct: Math.round(lossPct * 10) / 10, delayMs: delayMs === null ? null : Math.round(delayMs) };
}

/** Reads the counters of the incoming video. Null when no video is arriving yet. */
export async function readSample(pc: RTCPeerConnection): Promise<{ sample: Sample; delayMs: number | null; codec: string | null } | null> {
  let sample: Sample | null = null, delayMs: number | null = null, codecId = "";
  const codecs = new Map<string, string>();
  (await pc.getStats()).forEach((r) => {
    if (r.type === "inbound-rtp" && r.kind === "video") {
      sample = { at: r.timestamp, bytes: r.bytesReceived ?? 0, frames: r.framesReceived ?? r.framesDecoded ?? 0, received: r.packetsReceived ?? 0, lost: r.packetsLost ?? 0 };
      codecId = r.codecId ?? "";
    }
    if (r.type === "codec") codecs.set(r.id, String(r.mimeType).replace("video/", ""));
    if (r.type === "candidate-pair" && r.nominated && r.currentRoundTripTime !== undefined) delayMs = r.currentRoundTripTime * 1000;
  });
  return sample && { sample, delayMs, codec: codecs.get(codecId) ?? null };
}
