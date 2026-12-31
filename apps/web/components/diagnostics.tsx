"use client";
/** Shows where the chain from camera to screen breaks, using only what was really measured. */
import { CircleCheck, CircleDashed, CircleX, TriangleAlert } from "lucide-react";
import { edgeOnline, relative } from "@/lib/format";
import type { StreamStats } from "@/lib/stream-quality";
import type { LiveAi } from "./live-ai";
import { QUALITY } from "./camera";

type State = "ok" | "warn" | "bad" | "unknown";
type Row = { name: string; state: State; text: string };
const ICON = { ok: [CircleCheck, "text-good", "OK"], warn: [TriangleAlert, "text-warning", "Check"], bad: [CircleX, "text-critical", "Problem"], unknown: [CircleDashed, "text-ink-400", "Not known"] } as const;

type Cam = { status: string; last_error_message: string | null; last_health_check_at: string | null; connection_mode: "direct" | "edge" };
export type EdgeState = { name: string; status: string; last_seen_at: string | null };

export function diagnose({ camera: c, edge, stats, ai }: { camera: Cam; edge?: EdgeState; stats: StreamStats | null; ai?: LiveAi }): Row[] {
  const rows: Row[] = [];
  const edgeDown = !!edge && !edgeOnline(edge);
  if (edge) rows.push({ name: "Edge device at your site", state: edgeDown ? "bad" : "ok", text: edgeDown ? `${edge.name} was last seen ${relative(edge.last_seen_at)}. Check that the PC is on and has internet.` : `${edge.name} is connected.` });
  // An old result says nothing about now.
  const old = !c.last_health_check_at || Date.now() - new Date(c.last_health_check_at).getTime() > 5 * 60_000;
  const why = edgeDown ? "Cannot be checked while the Edge device is away." : c.last_health_check_at ? `Last checked ${relative(c.last_health_check_at)}.` : "Not checked yet.";
  const known = !edgeDown && !old && c.status !== "not_configured", problem = c.last_error_message ?? "";
  const row = (name: string, state: State, text: string) => rows.push(known ? { name, state, text } : { name, state: "unknown", text: why });
  row("Camera answers", c.status === "offline" ? "bad" : c.status === "unstable" ? "warn" : "ok", c.status === "offline" ? problem || "No answer. Check its power and network cable." : c.status === "unstable" ? problem || "Some recent checks failed." : "The camera answers on the network.");
  row("Login", c.status === "offline" ? "unknown" : c.status === "auth_failed" ? "bad" : "ok", c.status === "offline" ? "Cannot be checked while the camera is offline." : c.status === "auth_failed" ? "The camera refused the saved username or password." : "Accepted.");
  row("Video from the camera", c.status === "online" ? "ok" : c.status === "unstable" ? "warn" : c.status === "error" ? "bad" : "unknown", c.status === "online" ? "The stream was read in the last check." : c.status === "error" ? problem || "The stream could not be read." : c.status === "unstable" ? "The stream drops at times." : "Not reached yet.");
  rows.push(stats ? { name: "Video to this screen", state: stats.quality === "good" ? "ok" : stats.quality === "frozen" ? "bad" : "warn", text: QUALITY[stats.quality].help } : { name: "Video to this screen", state: "unknown", text: "No video is playing here now." });
  const a = ai?.state;
  rows.push({ name: "AI", state: a === "on" ? "ok" : a === "problem" ? "bad" : a === "no_rules" || a === "starting" ? "warn" : "unknown",
    text: a === "on" ? "Analysing this camera now." : a === "problem" ? "Not getting video, or AI stopped." : a === "no_rules" ? "On, but no rule is set, so it reports nothing." : a === "starting" ? "Starting." : a === "off" ? "Off for this camera." : "No information yet." });
  return rows;
}

export function Diagnostics(p: Parameters<typeof diagnose>[0]) {
  return (
    <ul className="divide-y divide-ink-700/60">
      {diagnose(p).map((r) => { const [Icon, colour, word] = ICON[r.state]; return (
        <li key={r.name} className="flex items-start gap-3 px-5 py-3">
          <Icon className={`mt-0.5 size-4 shrink-0 ${colour}`} aria-hidden />
          <div className="min-w-0 flex-1"><div className="text-sm text-ink-100">{r.name}</div><div className="text-xs leading-relaxed text-ink-300">{r.text}</div></div>
          <span className={`shrink-0 text-xs font-medium ${colour}`}>{word}</span>
        </li>); })}
    </ul>
  );
}
