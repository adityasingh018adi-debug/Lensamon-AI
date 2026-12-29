import type { Metadata } from "next";
import { PageHero } from "@/components/marketing/blocks";
import { PricingTable, type PublicPlan } from "@/components/marketing/PricingTable";

export const metadata: Metadata = { title: "Pricing" };
export const dynamic = "force-dynamic";

async function getPlans(): Promise<PublicPlan[] | null> {
  try {
    const res = await fetch(`${process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000"}/api/public/plans`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()).plans;
  } catch {
    return null;
  }
}

export default async function Pricing() {
  const plans = await getPlans();
  return (
    <>
      <PageHero eyebrow="Pricing" title="Simple plans that grow with your cameras">
        Every plan includes live monitoring, AI alerts and camera health. Prices exclude GST.
      </PageHero>
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        {plans ? <PricingTable plans={plans} /> : (
          <p className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">Pricing is temporarily unavailable. Please contact us for a quote.</p>
        )}
        <div className="mx-auto mt-14 max-w-3xl space-y-4 text-sm text-slate-600">
          <p><b className="text-navy-text">What counts as a camera?</b> Each video stream you connect, including each NVR channel.</p>
          <p><b className="text-navy-text">Is cloud recording included?</b> Event snapshots are included with standard retention. Continuous cloud recording is a separately priced add-on, because storage costs scale with footage.</p>
          <p><b className="text-navy-text">What happens if my subscription ends?</b> Your data is kept for a retention period so you can renew without losing configuration.</p>
        </div>
      </section>
    </>
  );
}
