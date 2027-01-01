"use client";
/** Shared pieces of all-camera monitoring: what AI can do on each camera, picture problems, evidence clips, camera picture settings. */
import { useEffect, useRef, useState } from "react";
import { Check, Download, EyeOff, FlaskConical, Minus, SlidersHorizontal, VideoOff } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { dateTime } from "@/lib/format";
import { Alert, Badge, Button, Card, CardHeader, Field, Select, Spinner } from "@/components/ui";

export type CapStatus = "model_unavailable" | "insufficient_visibility" | "needs_calibration" | "testing_required" | "supported" | "active";
export type Capability = { key: string; name: string; status: CapStatus; reason: string; running: boolean; fix: "teach" | "rules" | "picture" | "test" | null };
export type Clip = { id: string; status: "waiting" | "ready" | "failed" | "deleted"; reason: string | null; seconds: number | null; startedAt: string | null } | null;
export type MonCamera = {
  id: string; name: string; branch: string; location: string | null; status: string; online: boolean; connectionMode: string; aiOn: boolean; aiRunning: boolean; aiMessage: string | null;
  rulesOn: number; openAlerts: number; attention: string[]; capabilities: Capability[];
  quality: { known: boolean; source: "ai" | "photo" | null; measuredAt: string | null; problems: string[]; since: string | null; height: number | null; personPx: number | null; night: boolean | null;
    brightness: number | null; contrast: number | null; sharpness: number | null; frameShare: number | null };
  tests: { detection: string; correct: boolean; note: string | null; at: string; by: string | null }[];
};
export type Violation = { id: string; title: string; detection_type: string; priority: string; status: string; first_seen_at: string; last_seen_at: string; event_count: number; confidence: number | null; camera_id: string; camera: string; branch: string | null; snapshot_url: string | null; clip: Clip };

export const CAP: Record<CapStatus, { label: string; tone: "good" | "accent" | "warning" | "serious" | "neutral"; icon: typeof Check; text: string; help: string }> = {
  active: { label: "Active", tone: "good", icon: Check, text: "text-good", help: "Running now, and confirmed on this camera" },
  supported: { label: "Supported", tone: "accent", icon: Check, text: "text-accent-300", help: "Confirmed on this camera, but not running now" },
  testing_required: { label: "Testing required", tone: "warning", icon: FlaskConical, text: "text-warning", help: "Nobody has confirmed it on this camera yet" },
  needs_calibration: { label: "Needs calibration", tone: "warning", icon: SlidersHorizontal, text: "text-warning", help: "An area, photo or rule needs work" },
  insufficient_visibility: { label: "Insufficient visibility", tone: "serious", icon: EyeOff, text: "text-serious", help: "The camera cannot see this well enough" },
  model_unavailable: { label: "Model unavailable", tone: "neutral", icon: Minus, text: "text-ink-400", help: "No AI model for this has passed its test" },
};
export const PROBLEM: Record<string, { label: string; fix: string }> = {
  covered: { label: "Covered or black", fix: "Look at the camera: something may hang over it, or its picture is switched off." },
  dark: { label: "Too dark", fix: "Raise the brightness or exposure in the camera settings below." },
  overexposed: { label: "Too bright", fix: "Lower the exposure, or turn on WDR if a window or lamp is in view." },
  low_contrast: { label: "Poor visibility", fix: "Clean the camera cover. Steam or grease makes the picture flat." },
  blurry: { label: "Blurred", fix: "Clean the camera glass, then ask the installer to focus it again." },
  obstructed: { label: "View blocked", fix: "Move what stands in front of the camera." },
  moved: { label: "Camera was moved", fix: "Turn it back, or draw its areas again." },
  unstable: { label: "Video keeps stopping", fix: "Check the cable, Wi-Fi and the recorder." },
  low_resolution: { label: "Low resolution", fix: "Set the recorder's sub-stream to at least 704×576." },
};
export const ATTENTION: Record<string, string> = { offline: "No video", ai_stopped: "AI is on but not running", picture: "Picture problem", detection: "A rule cannot work properly" };

export function CapBadge({ status }: { status: CapStatus }) {
  const c = CAP[status], I = c.icon;
  return <Badge tone={c.tone}><I className="size-3" aria-hidden />{c.label}</Badge>;
}
/** The first two problems; the camera's own page lists all of them with what to do. */
export function Problems({ cam }: { cam: MonCamera }) {
  const all = cam.quality.problems, rest = all.slice(2);
  if (all.length) return <span className="flex flex-wrap gap-1">{all.slice(0, 2).map((p) => <Badge key={p} tone="serious">{PROBLEM[p]?.label ?? p}</Badge>)}
    {rest.length > 0 && <span className="self-center text-xs text-ink-300" title={rest.map((p) => PROBLEM[p]?.label ?? p).join(", ")}>+{rest.length} more</span>}</span>;
  return <span className="text-xs text-ink-300">{!cam.online ? "No video" : cam.quality.known ? "Good" : "Not measured yet"}</span>;
}

/** The ten seconds around an alert. Nothing plays by itself. */
export function ClipPlayer({ clip, poster, reload }: { clip: Clip; poster?: string | null; reload?: () => Promise<unknown> }) {
  const [broken, setBroken] = useState(false);
  const waiting = clip?.status === "waiting";
  useEffect(() => { if (!waiting || !reload) return; const t = setInterval(() => void reload(), 4000); return () => clearInterval(t); }, [waiting, reload]);
  if (clip?.status === "ready" && !broken) return <video controls playsInline preload="metadata" poster={poster ?? undefined} src={`/api/tenant/clips/${clip.id}/video`} onError={() => setBroken(true)} className="size-full bg-black object-contain" aria-label="Video of the event" />;
  return (
    <div className="flex size-full flex-col items-center justify-center gap-2 px-6 text-center text-xs text-ink-300">
      {waiting ? <Spinner /> : <VideoOff className="size-5" />}
      {broken ? "The clip could not be played. Reload the page to try again." : waiting ? "Saving the video: 5 seconds before and 5 seconds after." : clip?.status === "deleted" ? "The clip was deleted after the retention period." : clip ? clip.reason ?? "No clip could be saved." : "No clip for this alert."}
    </div>
  );
}
export function ClipDownload({ clip }: { clip: Clip }) {
  return clip?.status !== "ready" ? null : <a href={`/api/tenant/clips/${clip.id}/video?download=1`} className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-ink-200 hover:text-white sm:min-h-8"><Download className="size-4" /> Download clip</a>;
}

type Evidence = { on: boolean; days: number; choices: number[]; canChange: boolean };
export function EvidenceCard() {
  const { data, reload } = useApi<Evidence>("/tenant/evidence-settings");
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  if (!data) return null;
  const save = async (on: boolean, days: number) => { setBusy(true); setErr(null); try { await api("/tenant/evidence-settings", { method: "PUT", body: { on, days } }); await reload(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); } };
  return (
    <Card>
      <CardHeader title="Video evidence" description="A 10-second clip for each new alert: 5 seconds before and 5 seconds after." action={<Badge tone={data.on ? "good" : "neutral"} dot>{data.on ? "On" : "Off"}</Badge>} />
      <div className="space-y-3 p-5 text-sm text-ink-200">
        {err && <Alert tone="critical">{err}</Alert>}
        {data.canChange ? <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <label className="flex items-center gap-2"><input type="checkbox" checked={data.on} disabled={busy} onChange={(e) => void save(e.target.checked, data.days)} /> Save clips</label>
          <label className="flex items-center gap-2">Delete after <Select className="!w-auto" aria-label="Days to keep clips" value={data.days} disabled={busy || !data.on} onChange={(e) => void save(data.on, Number(e.target.value))}>{data.choices.map((d) => <option key={d} value={d}>{d === 1 ? "24 hours" : `${d} days`}</option>)}</Select></label>
        </div> : <p>{data.on ? `Clips are deleted after ${data.days === 1 ? "24 hours" : `${data.days} days`}.` : "Clips are turned off."}</p>}
        <p className="text-xs text-ink-400">Clips have no sound. At most 200 are saved a day.</p>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- picture settings inside the camera
type Values = { brightness?: number; contrast?: number; exposure?: string; exposureTime?: number; wdr?: string; wdrLevel?: number; irCut?: string };
type Range = { min: number; max: number };
type Options = { brightness?: Range; contrast?: Range; exposure?: string[]; exposureTime?: Range; wdr?: string[]; wdrLevel?: Range; irCut?: string[] };
type Cmd = { id: string; status: "pending" | "done" | "failed"; message: string | null; before: Values | null; after: Values | null; options: Options | null; change: Values | null };
const WORD: Record<string, string> = { AUTO: "Automatic", MANUAL: "Manual", ON: "On", OFF: "Off" };
/** IrCutFilter ON keeps infrared out (day picture), OFF lets it in (night picture). */
const IR: Record<string, string> = { AUTO: "Automatic", ON: "Day (colour)", OFF: "Night (infrared)" };
export const settingText = (v: Values) => Object.entries(v).map(([k, x]) => `${({ brightness: "Brightness", contrast: "Contrast", exposure: "Exposure", exposureTime: "Exposure time", wdr: "WDR", wdrLevel: "WDR strength", irCut: "Day and night" } as Record<string, string>)[k] ?? k} ${k === "irCut" ? IR[String(x)] ?? x : WORD[String(x)] ?? Math.round(Number(x) * 100) / 100}`).join(", ");

function Slide({ label, range, value, onChange }: { label: string; range: Range; value: number; onChange: (n: number) => void }) {
  const step = range.max - range.min > 10 ? 1 : (range.max - range.min) / 100;
  return <Field label={`${label}: ${Math.round(value * 100) / 100}`}><input type="range" className="w-full accent-[#5b78ff]" min={range.min} max={range.max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} /></Field>;
}

export function PictureControls({ cameraId, edge }: { cameraId: string; edge: boolean }) {
  const [now, setNow] = useState<Values | null>(null), [opt, setOpt] = useState<Options>({}), [draft, setDraft] = useState<Values>({}), [undo, setUndo] = useState<Values | null>(null);
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = async (change: Values | null, undoing = false) => {
    setBusy(true); setMsg(null);
    try {
      let { command: k } = await api<{ command: Cmd }>(`/tenant/cameras/${cameraId}/controls`, { method: "POST", body: { change } });
      while (k.status === "pending" && alive.current) { await new Promise((r) => setTimeout(r, 1500)); k = (await api<{ command: Cmd }>(`/tenant/cameras/${cameraId}/controls/${k.id}`)).command; }
      if (!alive.current) return;
      if (k.status === "failed") { setMsg({ tone: "critical", text: k.message ?? "The camera did not do this." }); return; }
      setNow(k.after ?? k.before ?? {}); setOpt(k.options ?? {}); setDraft({});
      if (change) {
        setUndo(undoing || !k.before ? null : Object.fromEntries(Object.keys(change).filter((x) => k.before![x as keyof Values] !== undefined).map((x) => [x, k.before![x as keyof Values]])));
        setMsg({ tone: "good", text: undoing ? "The earlier settings are back." : "Changed. Watch the picture for a minute, and undo it if it got worse." });
      }
    } catch (e) { if (alive.current) setMsg({ tone: "critical", text: errorMessage(e) }); } finally { if (alive.current) setBusy(false); }
  };
  const v = { ...now, ...draft }, set = (c: Values) => setDraft((d) => ({ ...d, ...c }));
  const words = (k: "exposure" | "wdr" | "irCut", label: string, names: Record<string, string>) => !!opt[k]?.length && v[k] !== undefined &&
    <Field label={label}><Select value={v[k]} onChange={(e) => set({ [k]: e.target.value })}>{opt[k]!.map((o) => <option key={o} value={o}>{names[o] ?? o}</option>)}</Select></Field>;
  const nothing = now && !(["brightness", "contrast", "exposure", "wdr", "irCut"] as const).some((k) => opt[k] && now[k] !== undefined);
  return (
    <Card id="picture">
      <CardHeader title="Camera picture settings" description="Changes only the settings inside this camera. Lights and kitchen equipment are never touched." />
      <div className="space-y-4 p-5">
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {!now ? <><p className="text-sm text-ink-300">Lensmon first asks the camera which settings it offers. Nothing is changed.{edge ? " The Edge computer does this, so it takes a few seconds." : ""}</p>
          <Button variant="secondary" disabled={busy} onClick={() => void run(null)}>{busy ? "Asking the camera…" : "Read the settings"}</Button></>
          : nothing ? <p className="text-sm text-ink-300">This camera offers no settings that can be changed from here. Use the camera&apos;s own menu.</p>
          : <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {opt.brightness && v.brightness !== undefined && <Slide label="Brightness" range={opt.brightness} value={v.brightness} onChange={(n) => set({ brightness: n })} />}
              {opt.contrast && v.contrast !== undefined && <Slide label="Contrast" range={opt.contrast} value={v.contrast} onChange={(n) => set({ contrast: n })} />}
              {words("exposure", "Exposure", WORD)}
              {v.exposure === "MANUAL" && opt.exposureTime && v.exposureTime !== undefined && <Slide label="Exposure time (µs)" range={opt.exposureTime} value={v.exposureTime} onChange={(n) => set({ exposureTime: n })} />}
              {words("wdr", "WDR (strong light and shadow together)", WORD)}
              {v.wdr === "ON" && opt.wdrLevel && v.wdrLevel !== undefined && <Slide label="WDR strength" range={opt.wdrLevel} value={v.wdrLevel} onChange={(n) => set({ wdrLevel: n })} />}
              {words("irCut", "Day and night picture", IR)}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy || !Object.keys(draft).length} onClick={() => void run(draft)}>{busy ? "Working…" : "Apply to camera"}</Button>
              {undo && <Button variant="secondary" disabled={busy} onClick={() => void run(undo, true)}>Undo last change</Button>}
            </div>
          </>}
      </div>
    </Card>
  );
}

export const clipLine = (v: Violation) => `${v.camera}${v.branch ? `, ${v.branch}` : ""} · ${dateTime(v.first_seen_at)}`;
