"use client";
import { useEffect, useRef, useState } from "react";
import { cx } from "@/components/ui";
import type { SceneLabel } from "./scene";

/**
 * 3D illustration: a CCTV camera sweeps a room, finds people and raises an alert.
 * The 3D code loads after the page is idle, draws only while visible, holds one still frame when the visitor
 * asked for less motion, and leaves the drawn poster in place when WebGL is missing or too slow.
 */
export function CameraScene({ className }: { className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const tags = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const el = host.current, box = tags.current;
    if (!el || !box) return;
    let stop: (() => void) | null = null, gone = false;
    const begin = async () => {
      // Not displayed (small screens hide the panel): download nothing.
      if (gone || !el.offsetWidth) return;
      try {
        const { startScene } = await import("./scene");
        if (gone) return;
        stop = startScene(el, { still: matchMedia("(prefers-reduced-motion: reduce)").matches, onFail: () => { if (!gone) setReady(false); }, onLabels: (l) => place(box, l) });
        setReady(true);
      } catch { /* The poster stays. */ }
    };
    const canIdle = "requestIdleCallback" in window; // older Safari has none
    const idle = canIdle ? window.requestIdleCallback(() => void begin(), { timeout: 1500 }) : window.setTimeout(() => void begin(), 400);
    return () => { gone = true; if (canIdle) window.cancelIdleCallback(idle as number); else clearTimeout(idle as number); stop?.(); };
  }, []);
  return (
    <div className={cx("isolate overflow-hidden bg-[radial-gradient(70%_60%_at_55%_38%,#172746,#0c1322_75%)]", className)} role="img"
      aria-label="Illustration: a security camera scans a kitchen, AI marks two people, and a person in a closed area raises an alert.">
      <Poster hidden={ready} />
      <div ref={host} className={cx("absolute inset-0 transition-opacity duration-700", ready ? "opacity-100" : "opacity-0")} aria-hidden />
      <div ref={tags} className={cx("pointer-events-none absolute inset-0 transition-opacity duration-700", ready ? "opacity-100" : "opacity-0")} aria-hidden />
    </div>
  );
}

/** Moves the text labels with the 3D figures without re-rendering React on every frame. */
function place(box: HTMLDivElement, labels: SceneLabel[]) {
  while (box.children.length < labels.length) {
    const n = document.createElement("span");
    n.className = "absolute left-0 top-0 whitespace-nowrap rounded px-2 py-0.5 text-xs font-semibold transition-opacity duration-200 will-change-transform";
    box.appendChild(n);
  }
  labels.forEach((l, i) => {
    const n = box.children[i] as HTMLElement;
    if (n.textContent !== l.text) n.textContent = l.text;
    n.style.opacity = l.show ? "1" : "0";
    n.style.transform = `translate(${l.x.toFixed(1)}px, ${l.y.toFixed(1)}px) translate(-50%, -130%)`;
    n.style.background = l.alert ? "var(--color-critical-strong)" : "var(--color-cyan)";
    n.style.color = l.alert ? "#fff" : "#04101f";
  });
}

function Poster({ hidden }: { hidden: boolean }) {
  return (
    <svg viewBox="0 0 600 600" className={cx("absolute inset-0 size-full transition-opacity duration-700", hidden ? "opacity-0" : "opacity-100")} aria-hidden>
      <path d="M262 232 L120 520 L520 520 Z" fill="#26d9ff" opacity=".07" />
      <g stroke="#34445f" fill="none">{[430, 465, 505].map((y) => <path key={y} d={`M60 ${y}H540`} opacity=".5" />)}</g>
      <g transform="rotate(18 290 190)"><rect x="190" y="150" width="200" height="78" rx="34" fill="#cfd8e6" /><path d="M180 148 h222 a14 14 0 0 1 14 14 v10 H180 Z" fill="#eef2f8" /><circle cx="204" cy="190" r="31" fill="#0c1322" /><circle cx="204" cy="190" r="15" fill="#4285ff" opacity=".8" /></g>
      <path d="M340 150 V70 H380" stroke="#8290a8" strokeWidth="13" fill="none" />
    </svg>
  );
}
