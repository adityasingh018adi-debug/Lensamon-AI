"use client";
import { CountUp } from "./CountUp";
import { cx } from "./ui";

export type Compliance = {
  days: number; passed: number; failed: number; score: number | null; previousScore: number | null;
  trend: { day: string; score: number | null; passed: number; failed: number }[];
  kinds: { kind: "checklist" | "temperatures" | "photos"; passed: number; failed: number; score: number | null }[];
  branches: { name: string; passed: number; failed: number; score: number | null }[];
  topFailures: { name: string; count: number }[];
};
export const KIND = { checklist: "Checklist tasks", temperatures: "Temperatures", photos: "Reviewed photos" } as const;
/** Bands help reading only; they are not an official grade. */
export const band = (s: number | null) => s === null ? { label: "No checks yet", colour: "var(--color-ink-600)" }
  : s >= 90 ? { label: "On track", colour: "var(--color-good)" } : s >= 75 ? { label: "Needs work", colour: "var(--color-warning)" } : { label: "Act now", colour: "var(--color-critical)" };

export function ScoreRing({ score, size = 148 }: { score: number | null; size?: number }) {
  const r = 62, len = 2 * Math.PI * r, b = band(score);
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 148 148" className="size-full -rotate-90" aria-hidden>
        <circle cx="74" cy="74" r={r} fill="none" stroke="var(--color-ink-700)" strokeWidth="9" />
        {score !== null && score > 0 && <circle cx="74" cy="74" r={r} fill="none" stroke={b.colour} strokeWidth="9" strokeLinecap="round" strokeDasharray={`${(score / 100) * len} ${len}`} style={{ transition: "stroke-dasharray .7s ease-out" }} />}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-3xl font-semibold tabular-nums tracking-tight text-white">{score === null ? "—" : <CountUp value={score} suffix="%" digits={score % 1 ? 1 : 0} />}</span>
        <span className="mt-0.5 text-xs text-ink-300">{b.label}</span>
      </div>
    </div>
  );
}

export function Bar({ score }: { score: number | null }) {
  return <div className="h-1.5 rounded-full bg-ink-700"><div className={cx("h-1.5 rounded-full", score !== null && "lm-grow-x")} style={{ width: `${score ?? 0}%`, background: band(score).colour }} /></div>;
}
export function Change({ now, before, days }: { now: number | null; before: number | null; days: number }) {
  if (now === null || before === null) return <span>No earlier {days} days to compare with</span>;
  const d = Math.round((now - before) * 10) / 10;
  return <span><span className={d > 0 ? "text-good" : d < 0 ? "text-critical" : ""}>{d > 0 ? "▲ +" : d < 0 ? "▼ −" : "="}{d ? Math.abs(d) : ""} {d ? "points" : "No change"}</span> vs the {days} days before</span>;
}
