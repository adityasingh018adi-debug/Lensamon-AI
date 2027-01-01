"use client";
import { LogoMark } from "@/components/Logo";
import Link from "next/link";
import { useState } from "react";
import { Key, World } from "./three/World";
import { cx } from "./ui";

export type NetCamera = { id: string; name: string; branch: string; status: string; ai_enabled: boolean; ai_status: string };

const STATE = {
  online: { label: "Online", colour: "var(--color-good)" }, unstable: { label: "Unstable", colour: "var(--color-warning)" },
  offline: { label: "Offline", colour: "var(--color-critical)" }, waiting: { label: "Not checked yet", colour: "var(--color-ink-400)" },
} as const;
const stateOf = (s: string): keyof typeof STATE => s === "online" ? "online" : s === "unstable" ? "unstable" : ["offline", "auth_failed", "error"].includes(s) ? "offline" : "waiting";

const flowing = (c: NetCamera, state: string) => (state === "online" || state === "unstable") && c.ai_enabled && c.ai_status === "active";

/** The company's real cameras in 3D. Falls back to the drawing below when 3D is not available. */
export function CameraNetwork({ cameras, total }: { cameras: NetCamera[]; total: number }) {
  const items = cameras.map((c) => { const state = stateOf(c.status); return { id: c.id, name: c.name, href: `/app/cameras/${c.id}`, state, flows: flowing(c, state), about: `${c.branch} · ${STATE[state].label} · AI ${c.ai_enabled ? "on" : "off"}` }; });
  const used = (Object.keys(STATE) as (keyof typeof STATE)[]).filter((k) => items.some((n) => n.state === k));
  return <World items={items} load={async () => (await import("./three/network")).startNetwork} className="min-h-64 sm:min-h-80" label={`${total} cameras connected to Lensmon AI`}
    hint={cameras.length < total ? `Showing ${cameras.length} of ${total} cameras` : items.some((i) => i.flows) ? "Moving light: AI is analysing that camera" : "Select a camera to open it"}
    legend={used.map((k) => <Key key={k} colour={STATE[k].colour}>{STATE[k].label}</Key>)} fallback={<FlatNetwork cameras={cameras} total={total} />} />;
}

/**
 * The company's real cameras around the AI service, drawn at an angle for depth (SVG, no WebGL).
 * A line moves only while that camera is online and AI is analysing it.
 */
function FlatNetwork({ cameras, total }: { cameras: NetCamera[]; total: number }) {
  const [hover, setHover] = useState<NetCamera | null>(null);
  const W = 640, H = 330, cx0 = W / 2, cy0 = 176;
  const inner = cameras.length > 14 ? Math.ceil(cameras.length / 3) : 0;
  const nodes = cameras.map((c, i) => {
    const ring = i < inner ? 0 : 1, n = ring ? cameras.length - inner : inner, k = ring ? i - inner : i;
    const a = (k / n) * Math.PI * 2 - Math.PI / 2 + (ring ? 0 : Math.PI / n);
    const r = inner ? (ring ? 1 : 0.62) : 0.92;
    return { c, x: cx0 + Math.cos(a) * 262 * r, y: cy0 + Math.sin(a) * 112 * r, state: stateOf(c.status) };
  }).sort((a, b) => a.y - b.y);
  const used = (Object.keys(STATE) as (keyof typeof STATE)[]).filter((k) => nodes.some((n) => n.state === k));
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="group" aria-label={`${total} cameras connected to Lensmon AI`}>
        <defs>
          <radialGradient id="net-floor"><stop offset="0" stopColor="var(--color-flame)" stopOpacity=".2" /><stop offset="1" stopColor="var(--color-flame)" stopOpacity="0" /></radialGradient>
          <linearGradient id="net-core" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--tile-a)" /><stop offset="1" stopColor="var(--tile-b)" /></linearGradient>
        </defs>
        <ellipse cx={cx0} cy={cy0} rx="300" ry="138" fill="url(#net-floor)" />
        {[1, 0.7, 0.4].map((k) => <ellipse key={k} cx={cx0} cy={cy0} rx={262 * k} ry={112 * k} fill="none" stroke="var(--color-ink-700)" />)}
        {nodes.map(({ c, x, y, state }) => {
          const flows = flowing(c, state);
          return <g key={c.id}><line x1={x} y1={y} x2={cx0} y2={cy0} stroke={STATE[state].colour} strokeOpacity={hover?.id === c.id ? 0.7 : 0.22} />
            {flows && <line x1={x} y1={y} x2={cx0} y2={cy0} stroke="var(--color-cyan)" strokeWidth="1.6" strokeLinecap="round" className="lm-flow" />}</g>;
        })}
        <g aria-hidden>
          <ellipse cx={cx0} cy={cy0 + 16} rx="52" ry="20" fill="var(--side)" stroke="var(--color-ink-500)" />
          <path d={`M${cx0 - 52},${cy0} v16 a52,20 0 0 0 104,0 v-16`} fill="url(#net-core)" stroke="var(--color-ink-500)" />
          <ellipse cx={cx0} cy={cy0} rx="52" ry="20" fill="var(--color-ink-800)" stroke="var(--color-accent-500)" />
          <g transform={`translate(${cx0 - 13} ${cy0 - 14})`}><LogoMark size={26} /></g>
        </g>
        {nodes.map(({ c, x, y, state }) => {
          const s = STATE[state], k = 0.82 + ((y - cy0 + 112) / 224) * 0.36;
          return (
            <Link key={c.id} href={`/app/cameras/${c.id}`} aria-label={`${c.name}, ${c.branch}: ${s.label}${c.ai_enabled ? ", AI on" : ", AI off"}`} onMouseEnter={() => setHover(c)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(c)} onBlur={() => setHover(null)}>
              <g transform={`translate(${x} ${y}) scale(${k})`}>
                <circle r="24" fill="transparent" />
                <ellipse cy="13" rx="14" ry="5" fill="#000" opacity=".35" />
                {state === "offline" && <circle r="13" fill="none" stroke={s.colour} className="lm-ring" />}
                <path d="M-13.5,0 v5 a13.5,13.5 0 0 0 27,0 v-5 Z" fill="var(--side)" stroke={s.colour} strokeOpacity=".5" />
                <circle r="13.5" fill="url(#net-core)" stroke={s.colour} strokeWidth={hover?.id === c.id ? 2.6 : 1.6} />
                <path d="M-6.5,-3.6 h8.4 v7.2 h-8.4 Z M1.9,-1.2 l4.6,-2.2 v6.8 l-4.6,-2.2 Z" fill={s.colour} />
              </g>
            </Link>
          );
        })}
      </svg>
      <div className="mt-1 flex min-h-5 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-ink-300">
        <span className={cx("truncate", hover && "text-ink-100")}>{hover ? <><strong>{hover.name}</strong> · {hover.branch} · {STATE[stateOf(hover.status)].label} · AI {hover.ai_enabled ? "on" : "off"}</>
          : cameras.length < total ? `Showing ${cameras.length} of ${total} cameras` : nodes.some(({ c, state }) => flowing(c, state)) ? "Moving line: AI is analysing that camera" : ""}</span>
        <span className="flex flex-wrap gap-3">{used.map((k) => <span key={k} className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: STATE[k].colour }} aria-hidden />{STATE[k].label}</span>)}</span>
      </div>
    </div>
  );
}
