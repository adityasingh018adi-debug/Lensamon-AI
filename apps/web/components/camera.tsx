"use client";
/** Shared camera UI: status labels and the live WebRTC (WHEP) player. */
import { useCallback, useEffect, useRef, useState } from "react";
import { CircleAlert, KeyRound, Loader2, PlugZap, VideoOff, WifiOff } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { readSample, rate, type Sample, type StreamStats } from "@/lib/stream-quality";
import { Badge, cx } from "@/components/ui";

export type CameraStatus = "online" | "offline" | "unstable" | "auth_failed" | "error" | "not_configured";

/** Status always shows a word, never colour alone. */
export const STATUS: Record<CameraStatus, { label: string; tone: "good" | "critical" | "warning" | "serious" | "neutral"; help: string }> = {
  online: { label: "Online", tone: "good", help: "Connected and streaming." },
  unstable: { label: "Unstable", tone: "warning", help: "Recent checks failed or the connection is dropping." },
  offline: { label: "Offline", tone: "critical", help: "Not reachable in the last two checks." },
  auth_failed: { label: "Login failed", tone: "serious", help: "The camera rejected the username or password." },
  error: { label: "Error", tone: "serious", help: "The camera answered but the stream could not be used." },
  not_configured: { label: "Waiting for first check", tone: "neutral", help: "No health check has run yet." },
};

export function CameraStatusBadge({ status }: { status: string }) {
  const s = STATUS[status as CameraStatus] ?? { label: status, tone: "neutral" as const, help: "" };
  return <span title={s.help}><Badge tone={s.tone} dot>{s.label}</Badge></span>;
}

export const QUALITY: Record<StreamStats["quality"], { label: string; bars: number; colour: string; help: string }> = {
  good: { label: "Good connection", bars: 3, colour: "#22c98b", help: "Good. Almost nothing is lost on the way." },
  fair: { label: "Fair connection", bars: 2, colour: "#f5b942", help: "Fair. Some video is lost or late, so short stops can happen." },
  poor: { label: "Poor connection", bars: 1, colour: "#f05252", help: "Poor. Much video is lost or late. Check this device's internet, then the site's upload." },
  frozen: { label: "Picture stopped", bars: 0, colour: "#f05252", help: "The picture has stopped. No new frames are arriving." },
};
/** Signal bars. The word is always there for screen readers and on hover, and in text when it is not good. */
function QualityMark({ stats }: { stats: StreamStats }) {
  const q = QUALITY[stats.quality];
  return (
    <span className="pointer-events-auto flex items-center gap-1 border-l border-white/25 pl-1.5" title={`${q.label}: ${stats.fps} frames per second, ${stats.kbps} kbit/s, ${stats.lossPct}% lost`}>
      <svg viewBox="0 0 12 10" className="h-2.5 w-3" aria-hidden>{[0, 1, 2].map((i) => <rect key={i} x={i * 4.4} y={7 - i * 3} width="3" height={3 + i * 3} rx=".6" fill={i < q.bars ? q.colour : "rgb(255 255 255 / .3)"} />)}</svg>
      <span className={stats.quality === "good" ? "sr-only" : undefined}>{q.label}</span>
    </span>
  );
}

type Playback = { stream: "main" | "sub"; whepUrl: string; token: string; expiresAt: string; sessionEndsAt: string; fallbackStream: "main" | null };
type PlayerState =
  | { kind: "connecting" } | { kind: "playing" } | { kind: "waiting"; reason: string; retryIn: number }
  | { kind: "denied"; reason: string } | { kind: "unavailable"; reason: string };

const waitForIce = (pc: RTCPeerConnection, ms: number) => new Promise<void>((resolve) => {
  if (pc.iceGatheringState === "complete") return resolve();
  const t = setTimeout(resolve, ms);
  pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); resolve(); } });
});

type PlayerProps = {
  cameraId: string; stream?: "main" | "sub"; className?: string; muted?: boolean;
  /** Drawn over the video while it plays; gets the video's own size. */
  overlay?: (size: { w: number; h: number }) => React.ReactNode;
  /** Connection measurements of the picture on screen, every few seconds; null while there is none. */
  onStats?: (s: StreamStats | null) => void;
};

/** An Edge device needs a few seconds to start full quality; after this long without a picture, stop trying. */
const HD_GIVE_UP_MS = 90_000;
/** Connected but no picture: the browser cannot decode the format (often H.265). */
const HD_NO_PICTURE_MS = 12_000;

/**
 * Live player. Grid tiles use the sub-stream. For full quality ("main") the normal picture shows at
 * once, and full quality replaces it only when its own picture has arrived, so the screen is never
 * black while it starts, and stays on the normal picture when full quality cannot be played.
 */
export function LivePlayer(props: PlayerProps) {
  return props.stream === "main" ? <HdPlayer {...props} /> : <StreamPlayer {...props} />;
}

function HdPlayer({ className, onStats, ...props }: PlayerProps) {
  const [normal, setNormal] = useState<"main" | "sub" | null>(null);
  const [hdLive, setHdLive] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const giveUp = useCallback((reason: string) => { setHdLive(false); setFailed(reason); }, []);
  return (
    <div className={cx("relative overflow-hidden bg-black", className)}>
      {!hdLive && <StreamPlayer {...props} onStats={onStats} stream="sub" className="absolute inset-0" onActual={setNormal} />}
      {/* "main" here means the camera has no lower-quality stream: what plays already is full quality. */}
      {normal === "sub" && !failed && <StreamPlayer {...props} onStats={hdLive ? onStats : undefined} stream="main" className={cx("absolute inset-0", !hdLive && "invisible")} onPicture={setHdLive} onGiveUp={giveUp} />}
      {normal === "sub" && !hdLive && (
        <div role="status" className="absolute left-2 top-8 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-x-2 gap-y-1 rounded bg-black/70 px-2 py-1 text-[11px] text-ink-100">
          {failed ? <>{failed}<button className="underline hover:text-strong" onClick={() => setFailed(null)}>Try full quality again</button></>
            : <><Loader2 className="size-3 animate-spin" aria-hidden /> Normal quality. Full quality is starting…</>}
        </div>
      )}
    </div>
  );
}

/**
 * One stream: gets a short-lived token from the API, negotiates WebRTC with the gateway (WHEP),
 * and reconnects with backoff when the camera or network drops.
 */
function StreamPlayer({ cameraId, stream = "sub", className, muted = true, overlay, onStats, onActual, onPicture, onGiveUp }: PlayerProps & {
  onActual?: (s: "main" | "sub") => void;
  /** Full quality behind the normal picture: told when its picture arrives or is lost. */
  onPicture?: (live: boolean) => void;
  onGiveUp?: (reason: string) => void;
}) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<PlayerState>({ kind: "connecting" });
  const [actual, setActual] = useState<"main" | "sub" | null>(null);
  const session = useRef<{ pc: RTCPeerConnection; resource: string | null; token: string } | null>(null);
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  const background = !!onGiveUp;
  const pass = useRef<Playback | null>(null);
  const triedSince = useRef(0);
  const watchdog = useRef<ReturnType<typeof setTimeout> | null>(null);

  const update = useCallback((s: PlayerState) => { if (alive.current) setState(s); }, []);

  const teardown = useCallback(() => {
    const s = session.current;
    session.current = null;
    if (watchdog.current) clearTimeout(watchdog.current);
    if (background && videoRef.current) videoRef.current.srcObject = null;
    if (!s) return;
    s.pc.close();
    if (s.resource) void fetch(s.resource, { method: "DELETE", headers: { Authorization: `Bearer ${s.token}` } }).catch(() => {});
  }, [background]);

  const connect = useCallback(async () => {
    if (!alive.current) return;
    if (timer.current) clearTimeout(timer.current);
    teardown();
    update({ kind: "connecting" });
    if (background) onPicture?.(false);
    const stop = (s: PlayerState & { reason: string }) => { update(s); onGiveUp?.(`Full quality is not available: ${s.reason}`); };
    const retry = (reason: string) => {
      if (!alive.current) return;
      if (background) {
        teardown();
        onPicture?.(false);
        triedSince.current ||= Date.now();
        if (Date.now() - triedSince.current > HD_GIVE_UP_MS) return onGiveUp?.("Normal quality. Full quality did not start: the camera or the site's internet did not send it.");
        update({ kind: "waiting", reason, retryIn: 2 });
        timer.current = setTimeout(() => void connect(), 2000);
        return;
      }
      const delay = Math.min(30, 2 ** Math.min(attempt.current, 5)) * 1000;
      attempt.current++;
      update({ kind: "waiting", reason, retryIn: Math.round(delay / 1000) });
      timer.current = setTimeout(() => void connect(), delay);
    };
    let pb: Playback;
    try {
      // A pass stays valid for new tries for about two minutes; the same one is used until shortly before that.
      const left = pass.current ? new Date(pass.current.expiresAt).getTime() - Date.now() : 0;
      pb = background && pass.current && left > 30_000 && left < 180_000 ? pass.current
        : await api<Playback>(`/tenant/cameras/${cameraId}/playback`, { method: "POST", body: { stream } });
      pass.current = pb;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return stop({ kind: "denied", reason: e.message });
      if (e instanceof ApiError && e.status === 503) return stop({ kind: "unavailable", reason: e.message });
      return retry("Could not reach Lensmon AI.");
    }
    if (!alive.current) return;
    setActual(pb.stream);
    onActual?.(pb.stream);
    const pc = new RTCPeerConnection();
    session.current = { pc, resource: null, token: pb.token };
    pc.addTransceiver("video", { direction: "recvonly" });
    pc.addTransceiver("audio", { direction: "recvonly" });
    pc.ontrack = (ev) => {
      const v = videoRef.current;
      if (v && ev.streams[0] && v.srcObject !== ev.streams[0]) { v.srcObject = ev.streams[0]; void v.play().catch(() => {}); }
    };
    pc.onconnectionstatechange = () => {
      if (session.current?.pc !== pc) return;
      if (pc.connectionState === "connected") { attempt.current = 0; update({ kind: "playing" }); }
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected" || pc.connectionState === "closed") {
        // Includes the gateway ending the session when its token window closes: reconnect quietly.
        retry("Connection lost. Reconnecting…");
      }
    };
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await waitForIce(pc, 1500);
      const res = await fetch(pb.whepUrl, {
        method: "POST", body: pc.localDescription!.sdp,
        headers: { "Content-Type": "application/sdp", Authorization: `Bearer ${pb.token}` },
      });
      if (res.status === 401 || res.status === 403) {
        teardown();
        pass.current = null;
        return stop({ kind: "denied", reason: "Access to this camera was refused." });
      }
      if (res.status === 404 || res.status === 400) {
        teardown();
        // The full-quality stream from an Edge device starts on request; give it a moment.
        return retry(pb.stream === "main" ? "Starting the full-quality stream…" : "The camera is not sending video right now.");
      }
      if (!res.ok) { teardown(); return retry(`Video gateway error (${res.status}).`); }
      const loc = res.headers.get("Location");
      if (session.current?.pc === pc) session.current.resource = loc ? new URL(loc, pb.whepUrl).toString() : null;
      await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
      if (background && session.current?.pc === pc) {
        watchdog.current = setTimeout(() => {
          if (session.current?.pc !== pc || videoRef.current?.videoWidth) return;
          teardown();
          const h265 = RTCRtpReceiver.getCapabilities?.("video")?.codecs.some((c) => /h265/i.test(c.mimeType));
          onGiveUp?.(h265 ? "Normal quality. Full quality connected but sent no picture."
            : "Normal quality. This browser cannot show the camera's full-quality video, which is probably H.265. Set the main stream to H.264 in the recorder.");
        }, HD_NO_PICTURE_MS);
      }
    } catch {
      teardown();
      retry("Could not connect to the video gateway.");
    }
  }, [cameraId, stream, background, teardown, update, onActual, onPicture, onGiveUp]);

  useEffect(() => {
    alive.current = true;
    attempt.current = 0;
    void connect();
    return () => { alive.current = false; if (timer.current) clearTimeout(timer.current); teardown(); };
  }, [connect, teardown]);

  const [stats, setStats] = useState<StreamStats | null>(null);
  const playing = state.kind === "playing" && size.w > 0;
  useEffect(() => {
    if (!playing) return;
    let prev: Sample | null = null, stop = false;
    const measure = async () => {
      const pc = session.current?.pc;
      // Browsers slow video down in a hidden tab, so measuring there would show a false problem.
      if (!pc || document.visibilityState !== "visible") { prev = null; return; }
      const r = await readSample(pc).catch(() => null);
      if (stop || !r) return;
      if (prev && r.sample.at > prev.at) {
        const v = videoRef.current;
        setStats({ ...rate(prev, r.sample, r.delayMs), codec: r.codec, width: v?.videoWidth ?? 0, height: v?.videoHeight ?? 0 });
      }
      prev = r.sample;
    };
    void measure();
    const t = setInterval(() => void measure(), 3000);
    return () => { stop = true; clearInterval(t); setStats(null); };
  }, [playing]);
  useEffect(() => { onStats?.(stats); }, [stats, onStats]);

  const measured = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const { videoWidth: w, videoHeight: h } = e.currentTarget;
    setSize({ w, h });
    if (w > 0 && session.current) { triedSince.current = 0; onPicture?.(true); }
  };

  return (
    <div className={cx(!/\babsolute\b/.test(className ?? "") && "relative", "overflow-hidden bg-black", className)}>
      <video ref={videoRef} onResize={measured} onLoadedData={measured}
        onLoadedMetadata={measured} muted={muted} playsInline autoPlay className="size-full object-contain" aria-label="Live camera video" />
      {state.kind === "playing" && size.w > 0 && overlay?.(size)}
      {state.kind !== "playing" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 lm-stage bg-ink-950/80 p-3 text-center text-xs text-ink-200">
          {state.kind === "connecting" && <><Loader2 className="size-5 animate-spin text-accent-400" aria-hidden /> Connecting…</>}
          {state.kind === "waiting" && <><WifiOff className="size-5 text-warning" aria-hidden /> {state.reason}<span className="text-ink-400">Retrying in {state.retryIn}s</span>
            <button className="rounded border border-ink-600 px-2 py-0.5 text-ink-100 hover:bg-ink-750" onClick={() => { attempt.current = 0; void connect(); }}>Retry now</button></>}
          {state.kind === "denied" && <><KeyRound className="size-5 text-serious" aria-hidden /> {state.reason}</>}
          {state.kind === "unavailable" && <><PlugZap className="size-5 text-ink-400" aria-hidden /> {state.reason}</>}
        </div>
      )}
      {state.kind === "playing" && actual && (
        <span className="pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-strong">
          <span className="size-1.5 animate-pulse rounded-full bg-[#ef4444]" aria-hidden /> LIVE{actual === "main" ? " · HD" : ""}
          {stats && <QualityMark stats={stats} />}
        </span>
      )}
    </div>
  );
}

export function NoVideo({ children }: { children: React.ReactNode }) {
  return <div className="flex size-full flex-col items-center justify-center gap-2 lm-stage bg-ink-950 p-3 text-center text-xs text-ink-400"><VideoOff className="size-5" aria-hidden />{children}</div>;
}
export { CircleAlert };
