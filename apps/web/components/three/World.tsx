"use client";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cx } from "@/components/ui";
import { place } from "./CameraScene";
import type { Actions } from "./parts";
import type { Options } from "./stage";

type Handle = { stop: () => void; highlight: (id: string | null) => void };
export type WorldItem = { id: string; name: string; href: string; /** One line shown under the scene while it is selected. */ about: string };

/**
 * Real records as objects in a 3D scene: point at one to read it, press it to open it.
 * Keyboard and screen-reader users get the same records as links. Without WebGL the `fallback` is shown instead.
 */
export function World<T extends WorldItem>({ items, load, fallback, hint, legend, className, label }: {
  items: T[]; load: () => Promise<(host: HTMLElement, o: Options, items: T[], a: Actions) => Handle>; fallback: ReactNode; hint: string; legend: ReactNode; className: string; label: string;
}) {
  const host = useRef<HTMLDivElement>(null), tags = useRef<HTMLDivElement>(null), handle = useRef<Handle | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [over, setOver] = useState<string | null>(null);
  const router = useRouter();
  // The page reloads its numbers often; build the scene again only when something drawn changed, not its text.
  const key = JSON.stringify(items.map(({ about: _, ...x }) => x));
  const stable = useMemo(() => items, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = host.current, box = tags.current;
    if (!el || !box) return;
    let gone = false;
    const begin = async () => {
      try {
        const start = await load();
        if (gone) return;
        box.replaceChildren();
        handle.current = start(el, { still: matchMedia("(prefers-reduced-motion: reduce)").matches, onFail: () => { if (!gone) setState("failed"); }, onLabels: (l) => place(box, l) },
          stable, { onHover: setOver, onPick: (id) => { const x = stable.find((i) => i.id === id); if (x) router.push(x.href); } });
        setState("ready");
      } catch { if (!gone) setState("failed"); }
    };
    const wait = window.setTimeout(() => void begin(), 60);
    return () => { gone = true; clearTimeout(wait); handle.current?.stop(); handle.current = null; };
  }, [stable, router]); // eslint-disable-line react-hooks/exhaustive-deps
  if (state === "failed") return <>{fallback}</>;
  const now = items.find((i) => i.id === over);
  return (
    <div className="flex h-full flex-col">
      <div className={cx("relative isolate flex-1 overflow-hidden rounded-lg lm-stage bg-[radial-gradient(75%_70%_at_50%_45%,#2b3059,#12142b_78%)]", className)}>
        <div ref={host} className={cx("absolute inset-0 transition-opacity duration-700", state === "ready" ? "opacity-100" : "opacity-0")} aria-hidden data-world={state} />
        <div ref={tags} className="pointer-events-none absolute inset-0" aria-hidden />
        <ul className="sr-only" aria-label={label}>
          {items.map((i) => <li key={i.id}><Link href={i.href} onFocus={() => { setOver(i.id); handle.current?.highlight(i.id); }} onBlur={() => { setOver(null); handle.current?.highlight(null); }}>{i.name}, {i.about}</Link></li>)}
        </ul>
      </div>
      <div className="mt-2 flex min-h-5 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-ink-300">
        <span className={cx("min-w-0 truncate", now && "text-ink-100")}>{now ? <><strong>{now.name}</strong> · {now.about}</> : hint}</span>
        <span className="flex flex-wrap gap-3">{legend}</span>
      </div>
    </div>
  );
}

export const Key = ({ colour, children }: { colour: string; children: ReactNode }) =>
  <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: colour }} aria-hidden />{children}</span>;
