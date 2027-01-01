"use client";
/** AI results drawn over live video: people and vehicles, watched zones, and area checks. */
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { cx } from "@/components/ui";
import type { Point } from "@/components/ai";

type Box = [number, number, number, number];
export type LiveZone = {
  ruleId: string; rule: string; type: string; mode: "items" | "clean" | null; name: string; polygon: Point[]; alert: boolean;
  state: "no_photo" | "waiting" | "clear" | "changed" | "hidden" | "cannot_compare" | null; changed: number | null; people?: number | null; countMode?: "above" | "below" | null; boxes: Box[];
};
export type LiveAi = {
  state: "on" | "off" | "no_rules" | "starting" | "problem"; looksForPeople: boolean;
  detections: { label: string; confidence: number; box: Box; missing?: string[] }[]; zones: LiveZone[];
};

/** Polls the newest AI results for the shown cameras, about once a second, only while the page is visible. */
export function useLiveAi(ids: string[], enabled = true): Record<string, LiveAi> {
  const [data, setData] = useState<Record<string, LiveAi>>({});
  const key = ids.slice(0, 16).join(",");
  useEffect(() => {
    if (!enabled || !key) return;
    let stop = false, timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let wait = 1000;
      if (document.visibilityState === "visible") {
        try {
          const r = await api<{ cameras: Record<string, LiveAi> }>(`/tenant/ai/live?cameras=${key}`);
          if (!stop) setData(r.cameras);
          if (!Object.values(r.cameras).some((c) => c.state === "on")) wait = 5000;
        } catch { if (!stop) setData({}); wait = 5000; } // never leave old boxes on screen
      }
      if (!stop) timer = setTimeout(() => void tick(), wait);
    };
    void tick();
    return () => { stop = true; clearTimeout(timer); };
  }, [key, enabled]);
  return enabled ? data : {};
}

const MISSING: Record<string, string> = { head: "No cap", uniform: "No uniform", shoes: "Wrong shoes", mask: "No mask", gloves: "No gloves" };
const RED = "#ef4444", GREEN = "#22c55e", BLUE = "#3b9eff", AMBER = "#f59e0b";
const zoneColour = (z: LiveZone) => z.alert ? RED : z.type !== "area_check" ? BLUE : z.state === "clear" ? GREEN : AMBER;

export function zoneText(z: LiveZone): string {
  if (z.type === "people_count") {
    if (z.people == null) return "";
    if (z.alert && z.countMode === "below" && z.people === 0) return "Nobody seen";
    return `${z.alert ? (z.countMode === "below" ? "Only " : z.people === 1 ? "Too long: " : "Too many: ") : ""}${z.people} ${z.people === 1 ? "person" : "people"}`;
  }
  if (z.type !== "area_check") return z.alert ? (z.type === "intrusion" ? "Person inside" : "Alert") : "";
  switch (z.state) {
    case "changed": return `${z.mode === "clean" ? "Check cleaning" : "Not clear"} ${Math.round((z.changed ?? 0) * 100)}%`;
    case "clear": return z.mode === "clean" ? "Looks clean" : "Clear";
    case "no_photo": return "Needs a photo";
    case "hidden": return "People in the way";
    case "cannot_compare": return "Light or camera changed";
    default: return "Checking";
  }
}

/** Sits on the video. `size` is the video's own size, so boxes stay aligned when the picture is letter-boxed. */
export function AiBoxes({ ai, size }: { ai: LiveAi | undefined; size: { w: number; h: number } }) {
  if (!ai || !size.w || !ai.zones.length && !ai.detections.length) return null;
  const { w, h } = size;
  const f = Math.max(w, h) / 38;
  const tag = (x: number, y: number, text: string, colour: string) => {
    const tw = text.length * f * 0.56 + f * 0.6, tx = Math.min(Math.max(0, x), Math.max(0, w - tw)), ty = Math.max(f * 1.35, y);
    return <g><rect x={tx} y={ty - f * 1.35} width={tw} height={f * 1.35} fill={colour} rx={f * 0.15} />
      <text x={tx + f * 0.3} y={ty - f * 0.36} fontSize={f} fontWeight={600} fill="#04101f">{text}</text></g>;
  };
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet" className="pointer-events-none absolute inset-0 size-full" role="img" aria-label="What AI sees now">
      {ai.zones.map((z) => (
        <g key={z.ruleId}>
          <polygon points={z.polygon.map(([x, y]) => `${x * w},${y * h}`).join(" ")} fill={zoneColour(z)} fillOpacity={z.alert ? 0.25 : 0.08} stroke={zoneColour(z)} strokeWidth={z.alert ? 3 : 2} vectorEffect="non-scaling-stroke" />
          {z.boxes.map(([x1, y1, x2, y2], i) => <rect key={i} x={x1 * w} y={y1 * h} width={(x2 - x1) * w} height={(y2 - y1) * h} fill="none" stroke={RED} strokeWidth={2} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />)}
        </g>
      ))}
      {ai.detections.map((d, i) => {
        const [x1, y1, x2, y2] = d.box, gone = d.missing?.length ? d.missing.map((m) => MISSING[m] ?? m).join(", ") : null, colour = gone ? RED : GREEN;
        return (
          <g key={i}>
            <rect x={x1 * w} y={y1 * h} width={(x2 - x1) * w} height={(y2 - y1) * h} fill="none" stroke={colour} strokeWidth={gone ? 3 : 2} strokeDasharray={d.confidence < 0.5 ? "4 3" : undefined} vectorEffect="non-scaling-stroke" />
            {tag(x1 * w, y1 * h, gone ?? `${d.label} ${Math.round(d.confidence * 100)}%`, colour)}
          </g>
        );
      })}
      {ai.zones.map((z) => {
        const t = [z.name, zoneText(z)].filter(Boolean).join(": ");
        return <g key={z.ruleId}>{tag(Math.min(...z.polygon.map((p) => p[0])) * w, Math.max(...z.polygon.map((p) => p[1])) * h, t, zoneColour(z))}</g>;
      })}
    </svg>
  );
}

/** Small label that always says whether AI is working on this camera, and why not. */
export function AiChip({ ai, cameraId, manage, status, className }: { ai: LiveAi | undefined; cameraId: string; manage: boolean; status: string; className?: string }) {
  if (!ai) return null;
  const people = ai.detections.filter((d) => d.label === "person").length, other = ai.detections.length - people;
  const alert = ai.zones.find((z) => z.alert);
  const [text, tone] = ai.state === "off" ? ["AI off", "bg-black/70 text-ink-200"]
    : ai.state === "no_rules" ? ["AI: no rule set", "bg-warning/90 text-black"]
    : ai.state === "starting" ? ["AI starting…", "bg-black/70 text-warning"]
    : ai.state === "problem" && status !== "online" ? ["AI waiting: no video", "bg-black/70 text-warning"]
    : ai.state === "problem" ? ["AI not working", "bg-critical-strong text-white"]
    : alert ? [`${alert.name}: ${zoneText(alert)}`, "bg-critical-strong text-white"]
    : [ai.looksForPeople ? `AI on · ${people} ${people === 1 ? "person" : "people"}${other ? ` · ${other} vehicle${other === 1 ? "" : "s"}` : ""}` : "AI on", "bg-black/70 text-good"];
  const cls = cx("max-w-full truncate rounded px-1.5 py-0.5 text-[10px] font-semibold", tone, className);
  return manage && ai.state !== "on" ? <Link href={`/app/cameras/${cameraId}/ai`} className={cx(cls, "pointer-events-auto underline-offset-2 hover:underline")}>{text}{ai.state === "off" || ai.state === "no_rules" ? " · set up" : ""}</Link>
    : <span className={cls}>{text}</span>;
}
