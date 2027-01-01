"use client";
/** Moving from camera to camera, shared by the camera page and the camera round. */
import Link from "next/link";
import { BrainCircuit, ChevronLeft, ChevronRight } from "lucide-react";
import { Card, CardHeader, cx } from "@/components/ui";

export type RoundCamera = {
  id: string; name: string; location: string | null; status: string; branch_id: string; branch: string;
  review: { result: "ok" | "problem"; reason: string | null; at: string; by: string | null; taskId: string | null } | null;
  /** The company's standard rules for this camera (checked by a person), and what AI watches on it. */
  rules: string[]; ai_rules: { id: string; name: string }[];
  tasks: { id: string; title: string; status: "open" | "done"; at: string }[];
};
export type Round = { cameras: RoundCamera[]; canMark: boolean; photoDays: number };

/** Large previous and next arrows over the video. The last camera is followed by the first. */
export function CameraArrows({ cameras, id, onGo }: { cameras: { id: string; name: string }[]; id: string; onGo: (id: string) => void }) {
  const i = cameras.findIndex((c) => c.id === id);
  if (i < 0 || cameras.length < 2) return null;
  const arrow = (step: 1 | -1) => {
    const c = cameras[(i + step + cameras.length) % cameras.length]!, Icon = step > 0 ? ChevronRight : ChevronLeft, text = `${step > 0 ? "Next" : "Previous"} camera: ${c.name}`;
    return <button type="button" onClick={() => onGo(c.id)} aria-label={text} title={text}
      className={cx("absolute top-1/2 z-10 grid size-12 -translate-y-1/2 place-items-center rounded-full border border-white/25 bg-black/65 text-strong hover:bg-accent-600", step > 0 ? "right-2" : "left-2")}><Icon className="size-7" aria-hidden /></button>;
  };
  return <>{arrow(-1)}{arrow(1)}</>;
}

export const notOk = (rule: string) => `Not OK: ${rule}`;

/** What must be right on this camera. A person checks the standard rules; AI watches only the rules set up for it. */
export function StandardRules({ cam, manage, ticked, onTick, onProblem }: { cam: RoundCamera; manage: boolean; ticked?: string[]; onTick?: (rule: string) => void; onProblem?: (rule: string) => void }) {
  /** From today's newest mark, or ticked just now. */
  const state = (r: string) => (ticked?.includes(r) || (cam.review?.result === "ok" && !ticked?.length) ? "ok" : cam.review?.reason?.includes(notOk(r)) ? "bad" : null);
  const small = "min-h-9 shrink-0 rounded-md border px-2.5 text-xs font-medium";
  const link = "shrink-0 text-xs text-accent-300 hover:text-strong";
  return (
    <Card>
      <CardHeader title="Standard rules" description={`${cam.name}. Checked by a person, not by AI.`} action={manage && <Link href="/app/cameras/rules" className={link}>Edit or add</Link>} />
      {!cam.rules.length ? <p className="px-5 py-4 text-sm text-ink-300">No standard rules for this camera.</p> : (
        <ul className="divide-y divide-ink-700/60">{cam.rules.map((r) => (
          <li key={r} className="flex items-center gap-3 px-5 py-1.5"><span className="min-w-0 flex-1 break-words py-1 text-sm text-ink-100">{r}</span>
            {onTick && onProblem ? <span className="flex shrink-0 gap-1.5">
              <button type="button" aria-pressed={state(r) === "ok"} aria-label={`OK: ${r}`} onClick={() => onTick(r)} className={cx(small, state(r) === "ok" ? "border-good bg-good/20 text-strong" : "border-ink-600 text-ink-200 hover:border-ink-400")}>OK</button>
              <button type="button" aria-pressed={state(r) === "bad"} aria-label={`Not OK: ${r}`} onClick={() => onProblem(r)} className={cx(small, state(r) === "bad" ? "border-critical bg-critical/25 text-strong" : "border-ink-600 text-ink-200 hover:border-ink-400")}>Not OK</button></span>
              : state(r) && <span className="shrink-0 text-xs text-ink-300">{state(r) === "ok" ? "OK today" : "Not OK today"}</span>}</li>))}</ul>)}
      <div className="border-t border-ink-700 px-5 py-3">
        <div className="flex items-center justify-between gap-3"><h3 className="flex items-center gap-2 text-xs font-medium text-ink-200"><BrainCircuit className="size-4" aria-hidden /> AI watches by itself</h3>
          {manage && <Link href={`/app/cameras/${cam.id}/ai`} className={link}>Edit or add</Link>}</div>
        {cam.ai_rules.length ? <ul className="mt-1.5 space-y-1 text-sm text-ink-100">{cam.ai_rules.map((r) => <li key={r.id} className="break-words">{r.name}</li>)}</ul> : <p className="mt-1.5 text-xs text-ink-300">Nothing on this camera yet.</p>}
      </div>
    </Card>
  );
}
