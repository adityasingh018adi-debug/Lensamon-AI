"use client";
import { useEffect } from "react";

/** Leans the plate under the mouse a few degrees. One listener for the whole page; does nothing on touch or with reduced motion. */
export function Motion3D() {
  useEffect(() => {
    if (!matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)").matches) return;
    let el: HTMLElement | null = null, raf = 0;
    const flat = () => { el?.style.removeProperty("--rx"); el?.style.removeProperty("--ry"); };
    const move = (e: PointerEvent) => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const next = (e.target as Element | null)?.closest?.<HTMLElement>("[data-tilt]") ?? null;
        if (next !== el) { flat(); el = next; }
        if (!el) return;
        const r = el.getBoundingClientRect(), most = Math.min(7, 1100 / r.width); // wide plates lean less
        el.style.setProperty("--ry", `${(((e.clientX - r.left) / r.width - 0.5) * 2 * most).toFixed(2)}deg`);
        el.style.setProperty("--rx", `${((0.5 - (e.clientY - r.top) / r.height) * 2 * most).toFixed(2)}deg`);
      });
    };
    document.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", flat);
    return () => { cancelAnimationFrame(raf); flat(); document.removeEventListener("pointermove", move); document.documentElement.removeEventListener("pointerleave", flat); };
  }, []);
  return null;
}
