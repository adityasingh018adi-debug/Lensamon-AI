"use client";
/** Moving from camera to camera, shared by the camera page and the camera round. */
import Link from "next/link";
import { BrainCircuit, ChevronLeft, ChevronRight } from "lucide-react";
import { Button, Card, CardHeader, cx } from "@/components/ui";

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
      className={cx("absolute top-1/2 z-10 grid size-12 -translate-y-1/2 place-items-center rounded-full border border-white/25 bg-black/65 text-white hover:bg-accent-600", step > 0 ? "right-2" : "left-2")}><Icon className="size-7" aria-hidden /></button>;
  };
  return <>{arrow(-1)}{arrow(1)}</>;
}

/** What must be right on this camera. A person checks the standard rules; AI watches only the rules set up for it. */
export function StandardRules({ cam, manage, onProblem }: { cam: RoundCamera; manage: boolean; onProblem?: (rule: string) => void }) {
  const link = "shrink-0 text-xs text-accent-300 hover:text-white";
  return (
    <Card>
      <CardHeader title="Standard rules" description={`Checked by you on ${cam.name}`} action={manage && <Link href="/app/cameras/rules" className={link}>Edit or add</Link>} />
      {!cam.rules.length ? <p className="px-5 py-4 text-sm text-ink-300">No standard rules for this camera.</p> : (
        <ul className="divide-y divide-ink-700/60">{cam.rules.map((r) => (
          <li key={r} className="flex items-center gap-3 px-5 py-1.5"><span className="min-w-0 flex-1 break-words py-1 text-sm text-ink-100">{r}</span>
            {onProblem && <Button variant="ghost" className="shrink-0 !px-2 text-xs" aria-label={`Not OK: ${r}`} onClick={() => onProblem(r)}>Not OK</Button>}</li>))}</ul>)}
      <div className="border-t border-ink-700 px-5 py-3">
        <div className="flex items-center justify-between gap-3"><h3 className="flex items-center gap-2 text-xs font-medium text-ink-200"><BrainCircuit className="size-4" aria-hidden /> AI watches by itself</h3>
          {manage && <Link href={`/app/cameras/${cam.id}/ai`} className={link}>Edit or add</Link>}</div>
        {cam.ai_rules.length ? <ul className="mt-1.5 space-y-1 text-sm text-ink-100">{cam.ai_rules.map((r) => <li key={r.id} className="break-words">{r.name}</li>)}</ul> : <p className="mt-1.5 text-xs text-ink-300">Nothing on this camera yet.</p>}
      </div>
    </Card>
  );
}
