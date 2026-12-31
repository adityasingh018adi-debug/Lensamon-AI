"use client";
import { useEffect, useRef, useState } from "react";

/** Counts from the last shown number to the new one. Shows the number at once when motion is reduced. */
export function CountUp({ value, suffix = "", digits = 0 }: { value: number; suffix?: string; digits?: number }) {
  const [shown, setShown] = useState(value);
  const from = useRef(0);
  useEffect(() => {
    const start = from.current;
    from.current = value;
    if (start === value || matchMedia("(prefers-reduced-motion: reduce)").matches || document.visibilityState !== "visible") { setShown(value); return; }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / 650);
      setShown(start + (value - start) * (1 - (1 - p) ** 3));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); setShown(value); };
  }, [value]);
  // The real number is what screen readers get, never the moving one.
  return <><span aria-hidden>{shown.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}{suffix}</span><span className="sr-only">{value}{suffix}</span></>;
}
