import type { PublicPlan } from "@/components/marketing/PricingTable";

/** Plans shown on the public site. Prices and limits come from the product's own plan table. */
export async function getPublicPlans(): Promise<PublicPlan[] | null> {
  try {
    const res = await fetch(`${process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000"}/api/public/plans`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()).plans;
  } catch {
    return null;
  }
}
