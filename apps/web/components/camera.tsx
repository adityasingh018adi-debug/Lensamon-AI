"use client";
/** Shared camera UI: status labels and the live WebRTC (WHEP) player. */
import { useCallback, useEffect, useRef, useState } from "react";
import { CircleAlert, KeyRound, Loader2, PlugZap, VideoOff, WifiOff } from "lucide-react";
import { api, ApiError } from "@/lib/api";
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

type Playback = { stream: "main" | "sub"; whepUrl: string; token: string; expiresAt: string; sessionEndsAt: string; fallbackStream: "main" | null };
type PlayerState =
  | { kind: "connecting" } | { kind: "playing" } | { kind: "waiting"; reason: string; retryIn: number }
  | { kind: "denied"; reason: string } | { kind: "unavailable"; reason: string };

const waitForIce = (pc: RTCPeerConnection, ms: number) => new Promise<void>((resolve) => {
  if (pc.iceGatheringState === "complete") return resolve();
  const t = setTimeout(resolve, ms);
  pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); resolve(); } });
});

/**
 * Live player. Gets a short-lived token from the API, negotiates WebRTC with the gateway (WHEP),
 * and reconnects with backoff when the camera or network drops. Grid tiles use the sub-stream;
 * full screen uses the main stream.
 */
export function LivePlayer({ cameraId, stream = "sub", className, muted = true, onState, overlay }: {
  cameraId: string; stream?: "main" | "sub"; className?: string; muted?: boolean; onState?: (s: PlayerState["kind"]) => void;
  /** Drawn over the video while it plays; gets the video's own size. */
  overlay?: (size: { w: number; h: number }) => React.ReactNode;
}) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<PlayerState>({ kind: "connecting" });
  const [actual, setActual] = useState<"main" | "sub" | null>(null);
  const session = useRef<{ pc: RTCPeerConnection; resource: string | null; token: string } | null>(null);
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  const update = useCallback((s: PlayerState) => { if (alive.current) { setState(s); onState?.(s.kind); } }, [onState]);

  const teardown = useCallback(() => {
    const s = session.current;
    session.current = null;
    if (!s) return;
    s.pc.close();
    if (s.resource) void fetch(s.resource, { method: "DELETE", headers: { Authorization: `Bearer ${s.token}` } }).catch(() => {});
  }, []);

  const connect = useCallback(async () => {
    if (!alive.current) return;
    if (timer.current) clearTimeout(timer.current);
    teardown();
    update({ kind: "connecting" });
    const retry = (reason: string) => {
      const delay = Math.min(30, 2 ** Math.min(attempt.current, 5)) * 1000;
      attempt.current++;
      update({ kind: "waiting", reason, retryIn: Math.round(delay / 1000) });
      timer.current = setTimeout(() => void connect(), delay);
    };
    let pb: Playback;
    try {
      pb = await api<Playback>(`/tenant/cameras/${cameraId}/playback`, { method: "POST", body: { stream } });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return update({ kind: "denied", reason: e.message });
      if (e instanceof ApiError && e.status === 503) return update({ kind: "unavailable", reason: e.message });
      return retry("Could not reach Lensmon AI.");
    }
    if (!alive.current) return;
    setActual(pb.stream);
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
      if (res.status === 401 || res.status === 403) { teardown(); return update({ kind: "denied", reason: "Access to this camera was refused." }); }
      if (res.status === 404 || res.status === 400) {
        teardown();
        // The full-quality stream from an Edge device starts on request; give it a moment.
        return retry(pb.stream === "main" ? "Starting the full-quality stream…" : "The camera is not sending video right now.");
      }
      if (!res.ok) { teardown(); return retry(`Video gateway error (${res.status}).`); }
      const loc = res.headers.get("Location");
      if (session.current?.pc === pc) session.current.resource = loc ? new URL(loc, pb.whepUrl).toString() : null;
      await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
    } catch {
      teardown();
      retry("Could not connect to the video gateway.");
    }
  }, [cameraId, stream, teardown, update]);

  useEffect(() => {
    alive.current = true;
    attempt.current = 0;
    void connect();
    return () => { alive.current = false; if (timer.current) clearTimeout(timer.current); teardown(); };
  }, [connect, teardown]);

  return (
    <div className={cx("relative overflow-hidden bg-black", className)}>
      <video ref={videoRef} onResize={(e) => setSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })}
        onLoadedMetadata={(e) => setSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })} muted={muted} playsInline autoPlay className="size-full object-contain" aria-label="Live camera video" />
      {state.kind === "playing" && size.w > 0 && overlay?.(size)}
      {state.kind !== "playing" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-ink-950/80 p-3 text-center text-xs text-ink-200">
          {state.kind === "connecting" && <><Loader2 className="size-5 animate-spin text-accent-400" aria-hidden /> Connecting…</>}
          {state.kind === "waiting" && <><WifiOff className="size-5 text-warning" aria-hidden /> {state.reason}<span className="text-ink-400">Retrying in {state.retryIn}s</span>
            <button className="rounded border border-ink-600 px-2 py-0.5 text-ink-100 hover:bg-ink-750" onClick={() => { attempt.current = 0; void connect(); }}>Retry now</button></>}
          {state.kind === "denied" && <><KeyRound className="size-5 text-serious" aria-hidden /> {state.reason}</>}
          {state.kind === "unavailable" && <><PlugZap className="size-5 text-ink-400" aria-hidden /> {state.reason}</>}
        </div>
      )}
      {state.kind === "playing" && actual && (
        <span className="pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white">
          <span className="size-1.5 animate-pulse rounded-full bg-[#ef4444]" aria-hidden /> LIVE{actual === "main" ? " · HD" : ""}
        </span>
      )}
    </div>
  );
}

export function NoVideo({ children }: { children: React.ReactNode }) {
  return <div className="flex size-full flex-col items-center justify-center gap-2 bg-ink-950 p-3 text-center text-xs text-ink-400"><VideoOff className="size-5" aria-hidden />{children}</div>;
}
export { CircleAlert };
