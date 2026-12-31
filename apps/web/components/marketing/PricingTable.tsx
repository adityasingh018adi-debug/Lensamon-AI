"use client";
import Link from "next/link";
import { useState } from "react";
import { PlanFeature } from "@/components/PlanFeature";
import { rupees } from "@/lib/format";
import { bestPlan } from "@/lib/plan-math";

export type PublicPlan = {
  code: string; name: string; description: string | null; camera_limit: number | null;
  price_monthly_paise: number | null; price_quarterly_paise: number | null; price_yearly_paise: number | null; extra_camera_monthly_paise: number | null;
  features: string[]; trial_days: number; is_custom: boolean;
};

/** The three plans we lead with. Any other public plan is listed below them as an in-between size. */
const MAIN = ["starter", "business", "enterprise"];
const AI_NAMES: Record<string, string> = {
  ai_person_detection: "people", ai_vehicle_detection: "vehicles", ai_intrusion: "restricted zones", ai_loitering: "loitering", ai_tamper: "camera tampering",
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function details(p: PublicPlan): [string, string][] {
  const has = (f: string) => p.features.includes(f) || p.features.includes("everything_in_business");
  const ai = p.features.map((f) => AI_NAMES[f]).filter(Boolean);
  return [
    ["Cameras", p.camera_limit ? `Up to ${p.camera_limit}` : "Your number"],
    ["AI detection", p.features.includes("everything_in_business") ? "Everything in Business, plus custom rules" : cap(ai.join(", "))],
    ["Storage", "Video stays on your recorder. Alert snapshots included"],
    ["Locations", has("multi_branch") ? "Multiple locations" : "Best for one location"],
    ["Support", p.features.includes("dedicated_support") ? "Dedicated support" : has("priority_support") ? "Priority support" : "Standard support"],
    ["More cameras", p.is_custom ? "Priced in your quote" : p.extra_camera_monthly_paise ? `${rupees(p.extra_camera_monthly_paise)} each per month, or a larger plan` : "Move to a larger plan"],
  ];
}

export function PricingTable({ plans, full = false }: { plans: PublicPlan[]; full?: boolean }) {
  const [cycle, setCycle] = useState<"monthly" | "yearly">("monthly");
  const [cameras, setCameras] = useState(8);
  const fit = bestPlan(plans, cameras, cycle);
  const main = MAIN.map((c) => plans.find((p) => p.code === c)).filter((p): p is PublicPlan => !!p);
  const other = plans.filter((p) => !main.includes(p));
  const price = (p: PublicPlan) => (cycle === "monthly" ? p.price_monthly_paise : p.price_yearly_paise);
  const per = cycle === "monthly" ? "month" : "year";
  const cta = (p: PublicPlan) => ({ href: p.is_custom ? "/contact" : `/register?plan=${p.code}`, label: p.is_custom ? "Contact sales" : p.trial_days ? `Start ${p.trial_days}-day trial` : "Get started" });
  return (
    <div>
      <div className="mb-10 flex justify-center">
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1 text-sm" role="group" aria-label="Billing cycle">
          {(["monthly", "yearly"] as const).map((c) => (
            <button key={c} aria-pressed={cycle === c} onClick={() => setCycle(c)}
              className={`rounded-md px-4 py-1.5 font-medium transition-colors ${cycle === c ? "bg-brand-600 text-white" : "text-slate-700 hover:text-brand-600"}`}>
              {cap(c)}
            </button>
          ))}
        </div>
      </div>
      <div className="mb-8 grid gap-5 lm-slab rounded-2xl border border-slate-200 bg-white p-6 md:grid-cols-[1fr_auto] md:items-center">
        <div>
          <label htmlFor="cams" className="font-semibold text-navy-900">How many cameras do you have?</label>
          <div className="mt-3 flex items-center gap-4">
            <input id="cams" type="range" min={1} max={64} value={Math.min(cameras, 64)} onChange={(e) => setCameras(Number(e.target.value))} className="h-10 w-full max-w-md accent-brand-600" />
            <input type="number" min={1} max={1000} value={cameras} aria-label="Number of cameras" onChange={(e) => setCameras(Math.max(1, Math.min(1000, Number(e.target.value) || 1)))}
              className="h-10 w-20 rounded-lg border border-slate-300 px-3 text-center font-semibold tabular-nums text-navy-900" />
          </div>
        </div>
        <div className="md:min-w-72 md:text-right" aria-live="polite">
          {fit ? <>
            <p className="text-sm text-slate-600">{fit.plan.name} plan{fit.extra ? ` + ${fit.extra} extra camera${fit.extra > 1 ? "s" : ""}` : `, up to ${fit.plan.camera_limit} cameras`}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-navy-900">{rupees(fit.total)}<span className="text-sm font-normal text-slate-600"> /{per}, plus GST</span></p>
            <p className="text-sm tabular-nums text-slate-600">About {rupees(Math.round(fit.total / cameras / (cycle === "yearly" ? 12 : 1)))} per camera each month</p>
          </> : <>
            <p className="font-semibold text-navy-900">This size gets its own price</p>
            <Link href="/contact" className="text-sm font-semibold text-brand-600 hover:text-brand-700">Ask us for a quote</Link>
          </>}
        </div>
      </div>
      <ul className="grid gap-6 lg:grid-cols-3">
        {main.map((p) => {
          const hl = p.code === "business";
          const amount = price(p);
          return (
            <li key={p.code} data-tilt className={`lm-reveal flex flex-col rounded-2xl border p-7 ${hl ? "lm-slab-dark border-navy-900 text-white lg:-my-3 lg:py-10" : "lm-slab border-slate-200"}`}>
              <h3 className={`text-xl font-semibold ${hl ? "" : "text-navy-900"}`}>{p.name}</h3>
              <p className={`mt-1 text-sm ${hl ? "text-slate-300" : "text-slate-600"}`}>{p.description}</p>
              <p className="mt-6">
                <span className={`text-4xl font-bold tabular-nums ${hl ? "" : "text-navy-900"}`}>{p.is_custom || amount == null ? "Custom" : rupees(amount)}</span>
                {!p.is_custom && amount != null && <span className={hl ? "text-slate-300" : "text-slate-600"}> /{per}, plus GST</span>}
              </p>
              <dl className={`mt-6 text-sm ${full ? "" : "flex-1"}`}>
                {details(p).map(([k, v]) => (
                  <div key={k} className={`grid grid-cols-[104px_1fr] gap-3 border-t py-2.5 ${hl ? "border-white/15" : "border-slate-200"}`}>
                    <dt className={hl ? "text-slate-300" : "text-slate-600"}>{k}</dt><dd className={`font-medium ${hl ? "" : "text-navy-900"}`}>{v}</dd>
                  </div>
                ))}
              </dl>
              {full && <ul className={`mt-4 flex-1 space-y-2 border-t pt-5 text-sm ${hl ? "border-white/15 text-slate-200" : "border-slate-200 text-slate-700"}`}>{p.features.map((f) => <PlanFeature key={f} feature={f} iconClass={hl ? "text-[#a9b8ff]" : "text-brand-600"} />)}</ul>}
              <Link href={cta(p).href} className={`lm-btn mt-6 rounded-lg px-4 py-3 text-center text-sm font-semibold ${hl ? "bg-brand-600 text-white hover:bg-brand-700" : "border border-slate-300 text-navy-900 hover:border-brand-600 hover:text-brand-600"}`}>{cta(p).label}</Link>
            </li>
          );
        })}
      </ul>
      {other.length > 0 && (
        <div className="mt-8 lm-slab rounded-2xl border border-slate-200 bg-white p-6">
          <h3 className="font-semibold text-navy-900">Need a size in between?</h3>
          <ul className="mt-3 divide-y divide-slate-100">
            {other.map((p) => (
              <li key={p.code} className="flex flex-wrap items-center gap-x-6 gap-y-1 py-3 text-sm">
                <span className="w-28 font-semibold text-navy-900">{p.name}</span>
                <span className="text-slate-600">{p.camera_limit ? `Up to ${p.camera_limit} cameras` : "Custom camera limit"}</span>
                <span className="tabular-nums text-navy-900">{price(p) == null ? "Custom" : `${rupees(price(p)!)} /${per}`}</span>
                <Link href={cta(p).href} className="ml-auto font-semibold text-brand-600 hover:text-brand-700">{cta(p).label}<span className="sr-only"> on {p.name}</span></Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
