"use client";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { EmblemKind } from "./emblem";

/** First match wins. Live video pages have no object: their graphics power belongs to the cameras. */
const PAGES: [RegExp, EmblemKind | null][] = [
  [/^\/app\/live/, null], [/^\/app\/cameras\/edge/, "chip"], [/^\/app\/(cameras|health)/, "camera"], [/^\/app\/alerts/, "bell"], [/^\/(app\/ai|admin\/ai-modules)/, "chip"],
  [/^\/app\/(tasks|compliance)/, "tasks"], [/^\/app\/hygiene/, "hat"], [/^\/(app|admin)\/(reports|summary)/, "chart"], [/^\/app\/branches/, "pin"], [/^\/app\/users/, "people"],
  [/^\/(app\/subscription|admin\/(plans|billing|payments))/, "card"], [/^\/(app|admin)\/(privacy|security)/, "shield"], [/^\/(app|admin)\/audit/, "sheets"],
  [/^\/(app|admin)\/(support|requests)/, "ring"], [/^\/admin\/clients/, "towers"], [/^\/(app|admin)\/(settings|integrations|system)/, "gear"], [/^\/(app|admin)$/, "eye"],
];

/** The small 3D object beside a page title. Decoration only: hidden from screen readers, gone when 3D is not available. */
export function PageEmblem() {
  const path = usePathname(), host = useRef<HTMLDivElement>(null), [failed, setFailed] = useState(false), [ready, setReady] = useState(false);
  const kind = PAGES.find(([r]) => r.test(path))?.[1] ?? null;
  useEffect(() => {
    const el = host.current;
    if (!el || !kind) return;
    let stop: (() => void) | null = null, gone = false;
    const begin = async () => {
      try {
        const { startEmblem } = await import("./emblem");
        if (gone) return;
        stop = startEmblem(el, { still: matchMedia("(prefers-reduced-motion: reduce)").matches, onFail: () => { if (!gone) setFailed(true); }, onLabels: () => {} }, kind);
        setReady(true);
      } catch { if (!gone) setFailed(true); }
    };
    const wait = window.setTimeout(() => void begin(), 120);
    return () => { gone = true; clearTimeout(wait); stop?.(); };
  }, [kind]);
  if (!kind || failed) return null;
  return <div ref={host} aria-hidden data-emblem={ready ? kind : undefined} className={`-my-2 size-14 shrink-0 transition-opacity duration-500 sm:size-[4.5rem] print:hidden ${ready ? "opacity-100" : "opacity-0"}`} />;
}
