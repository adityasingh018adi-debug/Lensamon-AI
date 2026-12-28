"use client";
import Link from "next/link";
import { useId, useState } from "react";
import { PilotBadge, SOLUTIONS } from "./solutions-data";

export function SolutionTabs() {
  const [active, setActive] = useState(SOLUTIONS[0].id);
  const base = useId();
  const current = SOLUTIONS.find((s) => s.id === active)!;
  const move = (dir: 1 | -1) => {
    const i = SOLUTIONS.findIndex((s) => s.id === active);
    const next = SOLUTIONS[(i + dir + SOLUTIONS.length) % SOLUTIONS.length];
    setActive(next.id);
    document.getElementById(`${base}-tab-${next.id}`)?.focus();
  };
  return (
    <div>
      <div role="tablist" aria-label="Solutions" className="flex gap-2 overflow-x-auto pb-1"
        onKeyDown={(e) => { if (e.key === "ArrowRight") move(1); if (e.key === "ArrowLeft") move(-1); }}>
        {SOLUTIONS.map((s) => {
          const on = s.id === active;
          return (
            <button key={s.id} id={`${base}-tab-${s.id}`} role="tab" aria-selected={on} aria-controls={`${base}-panel`}
              tabIndex={on ? 0 : -1} onClick={() => setActive(s.id)}
              className={`shrink-0 rounded-full border px-4 py-2 text-sm font-medium transition ${on ? "border-accent-500 bg-accent-500/15 text-white" : "border-ink-700 text-ink-300 hover:border-ink-500 hover:text-white"}`}>
              {s.label}
            </button>
          );
        })}
      </div>
      <div id={`${base}-panel`} role="tabpanel" aria-labelledby={`${base}-tab-${current.id}`} className="mt-8">
        <div className="flex flex-wrap items-center gap-3">
          <p className="max-w-2xl text-lg text-ink-100">{current.outcome}</p>
          {current.status === "pilot" && <PilotBadge />}
        </div>
        <ul className="mt-8 grid gap-5 sm:grid-cols-2">
          {current.cases.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex gap-4 rounded-xl border border-ink-700 bg-ink-800/60 p-5">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-500/12 text-accent-400"><Icon className="size-5" aria-hidden /></span>
              <div>
                <h3 className="font-semibold text-white">{title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-ink-300">{body}</p>
              </div>
            </li>
          ))}
        </ul>
        <Link href={`/solutions#${current.id}`} className="mt-6 inline-block text-sm font-medium text-accent-400 hover:text-accent-300">
          More about {current.label.toLowerCase()} →
        </Link>
      </div>
    </div>
  );
}

