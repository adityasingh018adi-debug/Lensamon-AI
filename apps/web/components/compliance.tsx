"use client";
import { CountUp } from "./CountUp";
import { cx } from "./ui";

type Score = { name: string; passed: number; failed: number; score: number | null };
export type Compliance = {
  days: number; passed: number; failed: number; score: number | null; previousScore: number | null;
  trend: { day: string; score: number | null; passed: number; failed: number }[];
  kinds: { kind: "checklist" | "temperatures" | "photos"; passed: number; failed: number; score: number | null }[];
  branches: (Score & { shifts: Score[] })[];
  shifts: Score[]; hours: { name: string; start: string; end: string }[]; period: string; previous: string;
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
        <span className="text-3xl font-semibold tabular-nums tracking-tight text-strong">{score === null ? "—" : <CountUp value={score} suffix="%" digits={score % 1 ? 1 : 0} />}</span>
        <span className="mt-0.5 text-xs text-ink-300">{b.label}</span>
      </div>
    </div>
  );
}

export function Bar({ score }: { score: number | null }) {
  return <div className="h-1.5 rounded-full bg-ink-700"><div className={cx("h-1.5 rounded-full", score !== null && "lm-grow-x")} style={{ width: `${score ?? 0}%`, background: band(score).colour }} /></div>;
}
export function Change({ now, before, days, previous = `the ${days} days before` }: { now: number | null; before: number | null; days: number; previous?: string }) {
  if (now === null || before === null) return <span>No checks in {previous} to compare with</span>;
  const d = Math.round((now - before) * 10) / 10;
  return <span><span className={d > 0 ? "text-good" : d < 0 ? "text-critical" : ""}>{d > 0 ? "▲ +" : d < 0 ? "▼ −" : "="}{d ? Math.abs(d) : ""} {d ? "points" : "No change"}</span> vs {previous}</span>;
}

/** Location by shift. The number is always written; the bar only helps to scan. */
export function ShiftTable({ d }: { d: Compliance }) {
  const cell = (x: Score) => x.score === null ? <span className="text-ink-400">No checks</span>
    : <div title={`${x.passed} of ${x.passed + x.failed} passed`}><span className="mb-1 block tabular-nums text-ink-100">{x.score}%</span><Bar score={x.score} /></div>;
  const all = { name: "All locations", passed: d.passed, failed: d.failed, score: d.score, shifts: d.shifts };
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Score by location and shift">
      <table className="w-full min-w-[36rem] text-left text-sm">
        <thead><tr className="border-b border-ink-700 text-xs text-ink-300">
          <th scope="col" className="px-5 py-2.5 font-medium">Location</th>
          {d.hours.map((h) => <th key={h.name} scope="col" className="px-3 py-2.5 font-medium"><span className="block text-ink-100">{h.name}</span><span className="font-normal tabular-nums">{d.hours.length > 1 ? `${h.start} to ${h.end}` : "All day"}</span></th>)}
          <th scope="col" className="px-5 py-2.5 font-medium">All shifts</th></tr></thead>
        <tbody>{(d.branches.length > 1 ? [...d.branches, all] : d.branches).map((b, i) => (
          <tr key={`${i}-${b.name}`} className="border-b border-ink-700/60 last:border-0">
            <th scope="row" className="max-w-48 truncate px-5 py-3 font-medium text-ink-100">{b.name}</th>
            {b.shifts.map((s) => <td key={s.name} className="px-3 py-3 align-top">{cell(s)}</td>)}
            <td className="px-5 py-3 align-top">{cell(b)}</td></tr>))}</tbody>
      </table>
    </div>);
}

/** Monday-to-Sunday weeks inside the period, from the daily numbers. */
export function weeks(trend: Compliance["trend"]) {
  const out: { from: string; to: string; passed: number; failed: number; score: number | null }[] = [];
  for (const t of trend) {
    if (!out.length || new Date(`${t.day}T00:00:00Z`).getUTCDay() === 1) out.push({ from: t.day, to: t.day, passed: 0, failed: 0, score: null });
    const w = out.at(-1)!;
    w.to = t.day; w.passed += t.passed; w.failed += t.failed;
    w.score = w.passed + w.failed ? Math.round((1000 * w.passed) / (w.passed + w.failed)) / 10 : null;
  }
  return out;
}
