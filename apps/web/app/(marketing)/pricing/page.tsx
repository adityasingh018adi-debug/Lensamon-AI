import type { Metadata } from "next";
import { PageHero } from "@/components/marketing/blocks";
import { PricingTable } from "@/components/marketing/PricingTable";
import { getPublicPlans } from "@/lib/public-plans";

export const metadata: Metadata = { title: "Pricing", description: "Lensmon AI plans by number of cameras for cafés, restaurants, hotels and central kitchens. No per-staff charges. Prices in rupees, GST extra." };
export const dynamic = "force-dynamic";

export default async function Pricing() {
  const plans = await getPublicPlans();
  return (
    <>
      <PageHero eyebrow="Pricing" title="Pay for cameras, never for staff">
        Every plan includes live monitoring, AI alerts and camera health. One subscription covers the cameras at all your locations.
      </PageHero>
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        {plans ? <PricingTable plans={plans} full /> : (
          <p className="lm-slab rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">Pricing is temporarily unavailable. Please contact us for a quote.</p>
        )}
        <div className="mx-auto mt-14 max-w-3xl space-y-4 text-sm text-slate-600">
          <p><b className="text-navy-text">What counts as a camera?</b> Each video stream you connect, including each NVR channel.</p>
          <p><b className="text-navy-text">What if I need more cameras?</b> {plans?.some((p) => p.extra_camera_monthly_paise) ? "Add single extra cameras where the plan shows a price for them, or move to a larger plan at any time." : "Move to a larger plan at any time."} For large sites, ask us for a quote.</p>
          <p><b className="text-navy-text">Are automatic PPE and hand-wash checks included?</b> They are still in development, so no plan includes or charges for them. Staff photo checks and checklists are available today.</p>
          <p><b className="text-navy-text">Is cloud recording included?</b> Event snapshots are included with standard retention. Continuous cloud recording is a separately priced add-on, because storage costs scale with footage.</p>
          <p><b className="text-navy-text">What happens if my subscription ends?</b> Your data is kept for a retention period so you can renew without losing configuration.</p>
        </div>
      </section>
    </>
  );
}
