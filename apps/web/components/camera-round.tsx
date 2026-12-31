"use client";
/** Moving from camera to camera, shared by the camera page and the camera round. */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cx } from "@/components/ui";

export type RoundCamera = {
  id: string; name: string; location: string | null; status: string; branch_id: string; branch: string;
  review: { result: "ok" | "problem"; reason: string | null; at: string; by: string | null; taskId: string | null } | null;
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
