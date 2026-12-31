"use client";
import { useEffect, useRef, useState } from "react";
import { AlertExample, FeatureVisual, StatusBadge } from "./detection";
import { FEATURES } from "./hospitality-data";

/** The 12 monitoring features as tabs: pick one to see an example picture, its status and an example alert. */
export function FeatureShowcase() {
  const [i, setI] = useState(5);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const f = FEATURES[i];
  // On phones the tabs scroll sideways: keep the chosen one visible without moving the page.
  useEffect(() => {
    const l = list.current, t = tabs.current[i];
    if (l && t) l.scrollLeft = t.offsetLeft - l.offsetLeft - 16;
  }, [i]);
  const go = (n: number) => { const k = (n + FEATURES.length) % FEATURES.length; setI(k); tabs.current[k]?.focus(); };
  return (
    <div className="grid gap-6 lg:grid-cols-12 lg:gap-10">
      <div ref={list} role="tablist" aria-label="Monitoring features" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-2 lg:mx-0 lg:col-span-4 lg:block lg:space-y-1 lg:overflow-visible lg:px-0"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); go(i + 1); }
          if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); go(i - 1); }
        }}>
        {FEATURES.map(({ id, icon: Icon, title }, n) => (
          <button key={id} ref={(el) => { tabs.current[n] = el; }} id={`f-tab-${id}`} role="tab" aria-selected={n === i} aria-controls="f-panel" tabIndex={n === i ? 0 : -1} onClick={() => setI(n)}
            className={`flex shrink-0 items-center gap-3 whitespace-nowrap rounded-lg border px-3.5 py-2.5 text-left text-sm font-medium transition-colors lg:w-full ${n === i ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-brand-50 lg:border-transparent lg:bg-transparent"}`}>
            <Icon className="size-4 shrink-0" aria-hidden />{title}
          </button>
        ))}
      </div>
      <div id="f-panel" role="tabpanel" aria-labelledby={`f-tab-${f.id}`} className="lg:col-span-8">
        <div key={f.id} className="lm-fade overflow-hidden lm-slab rounded-2xl border border-slate-200 bg-white shadow-xl shadow-navy-900/10">
          <FeatureVisual feature={f} sizes="(min-width: 1024px) 800px, 100vw" />
          <div className="grid gap-5 p-5 sm:grid-cols-5 sm:p-6">
            <div className="sm:col-span-3">
              <StatusBadge status={f.status} />
              <h3 className="mt-3 text-xl font-semibold text-navy-900">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{f.body}</p>
            </div>
            <div className="sm:col-span-2"><AlertExample feature={f} /></div>
          </div>
        </div>
        <p className="mt-3 text-xs text-slate-600">Pictures and alerts are illustrations, not customer sites or live detections.</p>
      </div>
    </div>
  );
}
