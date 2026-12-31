"use client";
import { useState } from "react";
import { Building2, Camera, ChefHat, ClipboardCheck, History, KeyRound, Store } from "lucide-react";

type Site = { name: string; kind: "kitchen" | "outlet"; online: number; cameras: string[]; incidents: [string, string][]; done: number; total: number; access: string };
/** Sample data, labelled as such on screen. */
const SITES: Site[] = [
  { name: "Central Kitchen", kind: "kitchen", online: 12, cameras: ["Receiving", "Vegetable prep", "Hot kitchen", "Cold room door", "Packing", "Dispatch bay", "+ 6 more"], incidents: [["Person in restricted zone", "Cold room, 2:14 pm"], ["Vehicle at dispatch bay", "Bay 2, 4:40 am"]], done: 17, total: 18, access: "kitchen manager and quality lead" },
  { name: "Outlet 01", kind: "outlet", online: 4, cameras: ["Counter", "Kitchen", "Store room", "Entrance"], incidents: [], done: 8, total: 8, access: "Outlet 01 manager" },
  { name: "Outlet 02", kind: "outlet", online: 4, cameras: ["Counter", "Kitchen", "Prep table", "Back door"], incidents: [["Hygiene photo: no hairnet", "Kitchen, 1:00 pm"]], done: 7, total: 8, access: "Outlet 02 manager" },
  { name: "Outlet 03", kind: "outlet", online: 3, cameras: ["Counter", "Kitchen (offline)", "Store room", "Entrance"], incidents: [["Camera offline", "Kitchen, 11:20 am"]], done: 6, total: 8, access: "Outlet 03 manager" },
  { name: "Outlet 04", kind: "outlet", online: 4, cameras: ["Counter", "Kitchen", "Store room", "Parking"], incidents: [["Person detected after hours", "Store room, 12:48 am"]], done: 8, total: 8, access: "Outlet 04 manager" },
  { name: "Outlet 05", kind: "outlet", online: 4, cameras: ["Counter", "Kitchen", "Bakery", "Entrance"], incidents: [], done: 8, total: 8, access: "Outlet 05 manager" },
];

export function OutletExplorer() {
  const [i, setI] = useState(0);
  const s = SITES[i];
  const pct = Math.round((s.done / s.total) * 100);
  const h = "flex items-center gap-2 text-sm font-semibold text-navy-900";
  return (
    <div className="overflow-hidden lm-slab rounded-2xl border border-slate-200 bg-white shadow-xl shadow-navy-900/10">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
        <span className="flex items-center gap-2 text-sm font-semibold text-navy-900"><Building2 className="size-4 text-brand-600" aria-hidden />Your company</span>
        <span className="rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900">Demo, sample data</span>
      </div>
      <div className="grid md:grid-cols-[210px_1fr]">
        <ul className="flex gap-2 overflow-x-auto border-b border-slate-200 bg-brand-50/60 p-3 md:block md:space-y-1 md:border-b-0 md:border-r">
          {SITES.map((x, n) => {
            const Icon = x.kind === "kitchen" ? ChefHat : Store;
            return (
              <li key={x.name} className="shrink-0">
                <button onClick={() => setI(n)} aria-pressed={n === i}
                  className={`flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${n === i ? "bg-brand-600 text-white" : "text-slate-700 hover:bg-white"}`}>
                  <Icon className="size-4 shrink-0" aria-hidden />{x.name}
                </button>
              </li>
            );
          })}
        </ul>
        <div key={s.name} className="lm-fade grid gap-6 p-5 sm:grid-cols-2 sm:p-6 md:min-h-[330px]" aria-live="polite">
          <div>
            <h3 className={h}><Camera className="size-4 text-brand-600" aria-hidden />Cameras at {s.name}</h3>
            <ul className="mt-3 flex flex-wrap gap-1.5">{s.cameras.map((c) => <li key={c} className="rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-700">{c}</li>)}</ul>
          </div>
          <div>
            <h3 className={h}><History className="size-4 text-brand-600" aria-hidden />Incident history</h3>
            <ul className="mt-3 space-y-2 text-xs text-slate-600">
              {s.incidents.length === 0 && <li>No incidents today</li>}
              {s.incidents.map(([t, w]) => <li key={t}><span className="block font-medium text-navy-900">{t}</span>{w}</li>)}
            </ul>
          </div>
          <div>
            <h3 className={h}><ClipboardCheck className="size-4 text-brand-600" aria-hidden />Hygiene checks today</h3>
            <p className="mt-3 text-xs text-slate-600"><span className="text-2xl font-semibold tabular-nums text-navy-900">{pct}%</span> done, {s.done} of {s.total}</p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-brand-100"><div className="lm-grow-x h-full rounded-full bg-brand-600" style={{ width: `${pct}%` }} /></div>
          </div>
          <div>
            <h3 className={h}><KeyRound className="size-4 text-brand-600" aria-hidden />Who can see it</h3>
            <p className="mt-3 text-xs leading-relaxed text-slate-600">Head office, {s.kind === "outlet" ? "and the " : ""}{s.access}. Managers see only the cameras you give them.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
