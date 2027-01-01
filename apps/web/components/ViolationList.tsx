"use client";
/** Newest alerts with photo and ten-second clip. The video loads only when someone presses play. */
import Link from "next/link";
import { useState } from "react";
import { ImageOff, Play } from "lucide-react";
import { Badge, Modal, cx } from "@/components/ui";
import { AlertStatusBadge, PriorityBadge } from "@/components/ai";
import { ClipDownload, ClipPlayer, clipLine, type Violation } from "@/components/monitoring";

export function ViolationList({ items, className }: { items: Violation[]; className?: string }) {
  const [open, setOpen] = useState<Violation | null>(null);
  return (
    <>
      <ul className={cx("grid grid-cols-1 gap-3 p-4 sm:grid-cols-2", className)}>
        {items.map((v) => (
          <li key={v.id} className="overflow-hidden rounded-lg border border-ink-700 bg-ink-850">
            <div className="relative aspect-video bg-black">
              {v.snapshot_url ? <img src={v.snapshot_url} alt="" loading="lazy" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center text-ink-400"><ImageOff className="size-5" aria-hidden /></div>}
              {v.clip?.status === "ready" ? <button onClick={() => setOpen(v)} className="lm-key lm-key-steel absolute bottom-2 left-2 inline-flex items-center gap-1.5 rounded-md min-h-10 px-3 text-xs sm:min-h-8 font-medium text-strong" aria-label={`Play the clip: ${v.title}, ${v.camera}`}><Play className="size-3.5 fill-current" /> {Math.round(v.clip.seconds ?? 10)} s clip</button>
                : <span className="absolute bottom-2 left-2"><Badge>{v.clip?.status === "waiting" ? "Saving clip" : v.clip?.status === "deleted" ? "Clip deleted" : "No clip"}</Badge></span>}
            </div>
            <div className="space-y-1.5 p-3">
              <Link href={`/app/alerts/${v.id}`} title={v.title} className="-my-1 line-clamp-2 py-1 text-sm font-medium text-ink-100 [overflow-wrap:anywhere] hover:text-accent-300">{v.title}</Link>
              <p className="text-xs text-ink-300 [overflow-wrap:anywhere]">{clipLine(v)}</p>
              <p className="flex flex-wrap items-center gap-1.5"><PriorityBadge priority={v.priority} /><AlertStatusBadge status={v.status} />{v.confidence !== null && <span className="text-xs text-ink-400">AI {Math.round(v.confidence * 100)}% sure</span>}</p>
            </div>
          </li>))}
      </ul>
      <Modal open={!!open} title={open?.title ?? ""} onClose={() => setOpen(null)} width="max-w-3xl">
        {open && <><div className="aspect-video overflow-hidden rounded-lg bg-black"><ClipPlayer clip={open.clip} poster={open.snapshot_url} /></div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-300"><span className="min-w-0 [overflow-wrap:anywhere]">{clipLine(open)}</span><ClipDownload clip={open.clip} /></div></>}
      </Modal>
    </>
  );
}
