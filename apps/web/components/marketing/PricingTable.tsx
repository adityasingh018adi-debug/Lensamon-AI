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
        <div className="inline-flex rounded-lg border border-ink-700 bg-ink-900 p-1 text-sm" role="tablist" aria-label="Billing cycle">
          {(["monthly", "yearly"] as const).map((c) => (
            <button key={c} role="tab" aria-selected={cycle === c} onClick={() => setCycle(c)}
              className={`rounded-md px-4 py-1.5 font-medium ${cycle === c ? "bg-accent-500 text-white" : "text-ink-300 hover:text-white"}`}>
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
            <div key={p.code} className={`flex flex-col rounded-xl border p-6 ${hl ? "border-accent-500/60 bg-accent-500/[0.06] ring-1 ring-accent-500/30" : "border-ink-700 bg-ink-800/60"}`}>
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-white">{p.name}</h3>
                {hl && <span className="rounded bg-accent-500/15 px-2 py-0.5 text-[11px] font-medium text-accent-300">Popular</span>}
              </div>
              <p className="mt-1 min-h-10 text-xs text-ink-300">{p.description}</p>
              <div className="mt-5">
                {p.is_custom || price === null ? (
                  <div className="text-2xl font-semibold text-white">Custom</div>
                ) : (
                  <div><span className="text-3xl font-semibold tabular-nums text-white">{rupees(price)}</span>
                    <span className="text-sm text-ink-400">/{cycle === "monthly" ? "month" : "year"}</span></div>
                )}
                <div className="mt-1 text-sm text-ink-200">{p.camera_limit ? `Up to ${p.camera_limit} cameras` : "Custom camera limit"}</div>
              </div>
              <ul className="mt-5 flex-1 space-y-2 text-sm text-ink-200">
                {p.features.map((f) => <li key={f} className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-accent-400" aria-hidden />{humanize(f)}</li>)}
              </ul>
              <Link href={p.is_custom ? "/contact" : `/register?plan=${p.code}`}
                className={`mt-6 rounded-lg px-4 py-2 text-center text-sm font-medium ${hl ? "bg-accent-500 text-white hover:bg-accent-600" : "border border-ink-600 text-ink-100 hover:border-ink-400"}`}>
                {p.is_custom ? "Contact sales" : p.trial_days ? `Start ${p.trial_days}-day trial` : "Get started"}
              </Link>
            </div>
          );
        })}
      </div>
    </div>
  );
}
