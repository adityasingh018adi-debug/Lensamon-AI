"use client";
import Link from "next/link";
import { useState } from "react";
import { Check } from "lucide-react";
import { humanize, rupees } from "@/lib/format";

export type PublicPlan = {
  code: string; name: string; description: string | null; camera_limit: number | null;
  price_monthly_paise: number | null; price_quarterly_paise: number | null; price_yearly_paise: number | null;
  features: string[]; trial_days: number; is_custom: boolean;
};

export function PricingTable({ plans }: { plans: PublicPlan[] }) {
  const [cycle, setCycle] = useState<"monthly" | "yearly">("monthly");
  const highlight = "professional";
  return (
    <div>
      <div className="mb-10 flex justify-center">
        <div className="inline-flex rounded-lg border border-slate-200 bg-brand-50 p-1 text-sm" role="tablist" aria-label="Billing cycle">
          {(["monthly", "yearly"] as const).map((c) => (
            <button key={c} role="tab" aria-selected={cycle === c} onClick={() => setCycle(c)}
              className={`rounded-md px-4 py-1.5 font-medium ${cycle === c ? "bg-brand-600 text-white" : "text-slate-600 hover:text-brand-600"}`}>
              {c === "monthly" ? "Monthly" : "Yearly"}
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-5">
        {plans.map((p) => {
          const price = cycle === "monthly" ? p.price_monthly_paise : p.price_yearly_paise;
          const hl = p.code === highlight;
          return (
            <div key={p.code} className={`flex flex-col rounded-xl border p-6 ${hl ? "border-brand-600 bg-brand-600/[0.06] ring-1 ring-brand-100" : "border-slate-200 bg-white"}`}>
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-navy-900">{p.name}</h3>
                {hl && <span className="rounded bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-600">Popular</span>}
              </div>
              <p className="mt-1 min-h-10 text-xs text-slate-600">{p.description}</p>
              <div className="mt-5">
                {p.is_custom || price === null ? (
                  <div className="text-2xl font-semibold text-navy-900">Custom</div>
                ) : (
                  <div><span className="text-3xl font-semibold tabular-nums text-navy-900">{rupees(price)}</span>
                    <span className="text-sm text-slate-500">/{cycle === "monthly" ? "month" : "year"}</span></div>
                )}
                <div className="mt-1 text-sm text-slate-700">{p.camera_limit ? `Up to ${p.camera_limit} cameras` : "Custom camera limit"}</div>
              </div>
              <ul className="mt-5 flex-1 space-y-2 text-sm text-slate-700">
                {p.features.map((f) => <li key={f} className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden />{humanize(f)}</li>)}
              </ul>
              <Link href={p.is_custom ? "/contact" : `/register?plan=${p.code}`}
                className={`mt-6 rounded-lg px-4 py-2 text-center text-sm font-medium ${hl ? "bg-brand-600 text-white hover:bg-brand-700" : "border border-slate-200 text-navy-text hover:border-brand-600"}`}>
                {p.is_custom ? "Contact sales" : p.trial_days ? `Start ${p.trial_days}-day trial` : "Get started"}
              </Link>
            </div>
          );
        })}
      </div>
    </div>
  );
}
