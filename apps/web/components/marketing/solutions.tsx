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
              className={`shrink-0 rounded-full border px-4 py-2 text-sm font-medium transition ${on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 text-slate-600 hover:border-brand-600 hover:text-brand-600"}`}>
              {s.label}
            </button>
          );
        })}
      </div>
      <div id={`${base}-panel`} role="tabpanel" aria-labelledby={`${base}-tab-${current.id}`} className="mt-8">
        <div className="flex flex-wrap items-center gap-3">
          <p className="max-w-2xl text-lg text-navy-text">{current.outcome}</p>
          {current.status === "pilot" && <PilotBadge />}
        </div>
        <ul className="mt-8 grid gap-5 sm:grid-cols-2">
          {current.cases.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex gap-4 rounded-xl border border-slate-200 bg-white p-5">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600"><Icon className="size-5" aria-hidden /></span>
              <div>
                <h3 className="font-semibold text-navy-900">{title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{body}</p>
              </div>
            </li>
          ))}
        </ul>
        <Link href={`/solutions#${current.id}`} className="mt-6 inline-block text-sm font-medium text-brand-600 hover:text-brand-600">
          More about {current.label.toLowerCase()} →
        </Link>
      </div>
    </div>
  );
}

