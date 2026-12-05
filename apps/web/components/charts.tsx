"use client";
/**
 * Minimal SVG charts. They plot only the data they are given: when there is nothing to
 * plot they render an explicit empty state instead of placeholder shapes.
 * Marks: thin bars with 4px rounded data-ends anchored to the baseline, 2px gaps,
 * 2px lines, recessive grid, hover tooltip on every mark.
 */
import { useState, type ReactNode } from "react";

type Point = { label: string; value: number; hint?: string };

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function Tooltip({ x, y, children }: { x: number | string; y: number; children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md border border-ink-600 bg-ink-900 px-2.5 py-1.5 text-xs text-ink-100 shadow-lg"
      style={{ left: x, top: y - 8 }}>
      {children}
    </div>
  );
}

export function ChartEmpty({ children }: { children: ReactNode }) {
  return <div className="flex h-44 items-center justify-center rounded-lg border border-dashed border-ink-700 px-6 text-center text-xs leading-relaxed text-ink-400">{children}</div>;
}

/** Single-series vertical bars (e.g. events per day). */
export function BarChart({ data, unit, empty, height = 176 }: { data: Point[]; unit: string; empty: ReactNode; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = data.reduce((s, d) => s + d.value, 0);
  if (!data.length || total === 0) return <ChartEmpty>{empty}</ChartEmpty>;
  const W = 600, H = height, padL = 32, padB = 22, padT = 8;
  const max = niceMax(Math.max(...data.map((d) => d.value)));
  const step = (W - padL) / data.length;
  const bw = Math.max(4, Math.min(28, step - 2));
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / max);
  const ticks = [0, max / 2, max];
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Bar chart of ${unit}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W} y1={y(t)} y2={y(t)} stroke="var(--color-ink-700)" strokeWidth={1} strokeDasharray={t === 0 ? undefined : "2 4"} />
            <text x={padL - 6} y={y(t) + 3} textAnchor="end" className="fill-ink-400 text-[10px]">{Number.isInteger(t) ? t : t.toFixed(1)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = padL + i * step + (step - bw) / 2;
          const top = y(d.value);
          const h = H - padB - top;
          const r = Math.min(4, h / 2, bw / 2);
          return (
            <g key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={padL + i * step} y={padT} width={step} height={H - padT - padB} fill="transparent" />
              {d.value > 0 && (
                <path d={`M${x},${H - padB} V${top + r} q0,-${r} ${r},-${r} h${bw - 2 * r} q${r},0 ${r},${r} V${H - padB} Z`}
                  fill="var(--color-series-1)" opacity={hover === null || hover === i ? 1 : 0.45} />
              )}
              {(i === 0 || i === data.length - 1 || i % Math.ceil(data.length / 7) === 0) && (
                <text x={x + bw / 2} y={H - 6} textAnchor="middle" className="fill-ink-400 text-[10px]">{d.label}</text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && data[hover] && (
        <Tooltip x={`${((padL + hover * step + step / 2) / W) * 100}%`} y={0}>
          <span className="text-ink-300">{data[hover]!.hint ?? data[hover]!.label}</span> · <b className="tabular-nums">{data[hover]!.value}</b> {unit}
        </Tooltip>
      )}
    </div>
  );
}

/** Ranked horizontal bars with direct labels (e.g. detection categories). */
export function HBarList({ data, unit, empty }: { data: Point[]; unit: string; empty: ReactNode }) {
  if (!data.length) return <ChartEmpty>{empty}</ChartEmpty>;
  const max = Math.max(...data.map((d) => d.value));
  return (
    <ul className="space-y-2.5">
      {data.map((d) => (
        <li key={d.label} title={`${d.label}: ${d.value} ${unit}`}>
          <div className="mb-1 flex justify-between text-xs"><span className="text-ink-200">{d.label}</span><span className="tabular-nums text-ink-300">{d.value}</span></div>
          <div className="h-2 rounded-full bg-ink-750"><div className="h-2 rounded-full bg-series-1" style={{ width: `${(d.value / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

const STATUS = [
  { key: "online", label: "Online", color: "var(--color-good)" },
  { key: "unstable", label: "Unstable", color: "var(--color-warning)" },
  { key: "offline", label: "Offline", color: "var(--color-critical)" },
  { key: "other", label: "Not configured", color: "var(--color-ink-600)" },
] as const;

/** Per-branch camera health as stacked status bars, with legend and counts in text. */
export function StatusStack({ rows, empty }: { rows: { name: string; cameras: number; online: number; unstable: number; offline: number }[]; empty: ReactNode }) {
  const withCams = rows.filter((r) => r.cameras > 0);
  if (!withCams.length) return <ChartEmpty>{empty}</ChartEmpty>;
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-300">
        {STATUS.map((s) => <span key={s.key} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: s.color }} />{s.label}</span>)}
      </div>
      <ul className="space-y-3">
        {withCams.map((r) => {
          const parts = { online: r.online, unstable: r.unstable, offline: r.offline, other: r.cameras - r.online - r.unstable - r.offline };
          return (
            <li key={r.name}>
              <div className="mb-1 flex justify-between text-xs">
                <span className="text-ink-200">{r.name}</span>
                <span className="tabular-nums text-ink-300">{r.online} online · {r.offline} offline · {r.cameras} total</span>
              </div>
              <div className="flex h-2.5 gap-[2px] overflow-hidden rounded">
                {STATUS.map((s) => parts[s.key] > 0 && (
                  <div key={s.key} title={`${s.label}: ${parts[s.key]}`} style={{ width: `${(parts[s.key] / r.cameras) * 100}%`, background: s.color }} />
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Single-series line on a 0–100 scale (e.g. uptime %). */
export function PercentLine({ data, empty }: { data: Point[]; empty: ReactNode }) {
  const [hover, setHover] = useState<number | null>(null);
  if (data.length < 2) return <ChartEmpty>{empty}</ChartEmpty>;
  const W = 600, H = 176, padL = 32, padB = 22, padT = 8;
  const x = (i: number) => padL + ((W - padL - 8) * i) / (data.length - 1);
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / 100);
  const path = data.map((d, i) => `${i ? "L" : "M"}${x(i)},${y(d.value)}`).join(" ");
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Uptime percentage line chart">
        {[0, 50, 100].map((t) => (
          <g key={t}>
            <line x1={padL} x2={W} y1={y(t)} y2={y(t)} stroke="var(--color-ink-700)" strokeDasharray={t ? "2 4" : undefined} />
            <text x={padL - 6} y={y(t) + 3} textAnchor="end" className="fill-ink-400 text-[10px]">{t}%</text>
          </g>
        ))}
        <path d={path} fill="none" stroke="var(--color-series-1)" strokeWidth={2} strokeLinejoin="round" />
        {data.map((d, i) => (
          <g key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <rect x={x(i) - 14} y={padT} width={28} height={H - padT - padB} fill="transparent" />
            <circle cx={x(i)} cy={y(d.value)} r={hover === i ? 5 : 4} fill="var(--color-series-1)" stroke="var(--color-ink-800)" strokeWidth={2} />
            <text x={x(i)} y={H - 6} textAnchor="middle" className="fill-ink-400 text-[10px]">{d.label}</text>
          </g>
        ))}
      </svg>
      {hover !== null && data[hover] && (
        <Tooltip x={`${(x(hover) / W) * 100}%`} y={y(data[hover]!.value) * 0.85}>
          {data[hover]!.hint ?? data[hover]!.label} · <b className="tabular-nums">{data[hover]!.value}%</b>
        </Tooltip>
      )}
    </div>
  );
}
