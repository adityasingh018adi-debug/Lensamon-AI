/** Finds the cheapest plan for a number of cameras. All limits and prices come from the plan table; the server prices the real order. */
type P = { code: string; camera_limit: number | null; is_custom: boolean; extra_camera_monthly_paise: number | null;
  price_monthly_paise: number | null; price_quarterly_paise: number | null; price_yearly_paise: number | null };
export type Cycle = "monthly" | "quarterly" | "yearly";
const MONTHS: Record<Cycle, number> = { monthly: 1, quarterly: 3, yearly: 12 };

export function bestPlan<T extends P>(plans: T[], cameras: number, cycle: Cycle): { plan: T; extra: number; total: number } | null {
  let best: { plan: T; extra: number; total: number } | null = null;
  for (const plan of plans) {
    const price = plan[`price_${cycle}_paise`];
    if (plan.is_custom || price === null || plan.camera_limit === null) continue;
    const extra = Math.max(0, cameras - plan.camera_limit);
    if (extra && plan.extra_camera_monthly_paise === null) continue;
    const total = Number(price) + extra * Number(plan.extra_camera_monthly_paise ?? 0) * MONTHS[cycle];
    if (!best || total < best.total || (total === best.total && plan.camera_limit > best.plan.camera_limit!)) best = { plan, extra, total };
  }
  return best;
}
