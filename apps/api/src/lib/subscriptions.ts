import type pg from "pg";
import { z } from "zod";
import { badRequest } from "./errors.js";

export const billingCycle = z.enum(["monthly", "quarterly", "yearly", "custom"]);
export type BillingCycle = z.infer<typeof billingCycle>;

const CYCLE_MONTHS: Record<Exclude<BillingCycle, "custom">, number> = { monthly: 1, quarterly: 3, yearly: 12 };

export function addMonths(d: Date, months: number): Date {
  const r = new Date(d);
  const day = r.getUTCDate();
  r.setUTCMonth(r.getUTCMonth() + months);
  if (r.getUTCDate() < day) r.setUTCDate(0); // clamp e.g. 31 Jan + 1 month → 28/29 Feb
  return r;
}

export function periodEnd(start: Date, cycle: BillingCycle): Date | null {
  return cycle === "custom" ? null : addMonths(start, CYCLE_MONTHS[cycle]);
}

export type PlanRow = {
  id: string;
  code: string;
  name: string;
  camera_limit: number | null;
  price_monthly_paise: string | null;
  price_quarterly_paise: string | null;
  price_yearly_paise: string | null;
  trial_days: number;
  is_custom: boolean;
  is_active: boolean;
};

export async function getPlan(c: pg.PoolClient, code: string): Promise<PlanRow> {
  const plan = (await c.query("SELECT * FROM subscription_plans WHERE code = $1", [code])).rows[0] as PlanRow | undefined;
  if (!plan) throw badRequest(`Unknown plan "${code}"`, "unknown_plan");
  if (!plan.is_active) throw badRequest(`Plan "${plan.name}" is not active`, "inactive_plan");
  return plan;
}

/** Plan list price for a cycle, in paise, or null when the plan has no price for that cycle. */
export function planPrice(plan: PlanRow, cycle: BillingCycle): number | null {
  const v = cycle === "monthly" ? plan.price_monthly_paise
    : cycle === "quarterly" ? plan.price_quarterly_paise
    : cycle === "yearly" ? plan.price_yearly_paise : null;
  return v === null ? null : Number(v);
}

export const subscriptionInput = z.object({
  planCode: z.string().min(2).max(40),
  billingCycle,
  /** "trial" starts a trial; "active" records a paid/arranged subscription agreed outside online checkout. */
  mode: z.enum(["trial", "active"]),
  trialDays: z.number().int().min(1).max(90).optional(),
  cameraLimit: z.number().int().min(0).max(10000).optional(),
  extraCameras: z.number().int().min(0).max(10000).optional(),
  pricePaise: z.number().int().min(0).max(1_000_000_000).optional(),
  periodStart: z.coerce.date().optional(),
  periodEnd: z.coerce.date().optional(),
  notes: z.string().max(1000).optional(),
});
export type SubscriptionInput = z.infer<typeof subscriptionInput>;

/**
 * Creates or replaces a tenant's live subscription (Super Admin manual assignment).
 * Any existing live subscription is closed as 'cancelled' so history is preserved.
 */
export async function assignSubscription(
  c: pg.PoolClient,
  tenantId: string,
  input: SubscriptionInput,
  actorId: string | null,
  defaultTrialDays: number,
  graceDays = 0,
): Promise<{ id: string }> {
  const plan = await getPlan(c, input.planCode);
  const cameraLimit = input.cameraLimit ?? plan.camera_limit;
  if (cameraLimit === null || cameraLimit === undefined) {
    throw badRequest("A camera limit is required for custom (Enterprise) plans.", "camera_limit_required");
  }
  const start = input.periodStart ?? new Date();
  let end: Date | null;
  let trialEndsAt: Date | null = null;
  if (input.mode === "trial") {
    const days = input.trialDays ?? (plan.trial_days || defaultTrialDays);
    end = new Date(start.getTime() + days * 86_400_000);
    trialEndsAt = end;
  } else {
    end = input.periodEnd ?? periodEnd(start, input.billingCycle);
    if (!end) throw badRequest("An end date is required for a custom billing cycle.", "period_end_required");
  }
  if (end <= start) throw badRequest("The end date must be after the start date.", "invalid_period");

  const price = input.mode === "trial" ? 0 : input.pricePaise ?? planPrice(plan, input.billingCycle);
  if (price === null) {
    throw badRequest(`Plan "${plan.name}" has no ${input.billingCycle} price. Enter an agreed price.`, "price_required");
  }

  await c.query(
    `UPDATE subscriptions SET status = 'cancelled', cancelled_at = now()
     WHERE tenant_id = $1 AND status IN ('trialing', 'active', 'past_due', 'suspended')`, [tenantId]);
  const r = await c.query(
    `INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, camera_limit, extra_cameras, price_paise,
       trial_ends_at, current_period_start, current_period_end, grace_period_ends_at, notes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
    [tenantId, plan.id, input.mode === "trial" ? "trialing" : "active", input.billingCycle, cameraLimit,
     input.extraCameras ?? 0, price, trialEndsAt, start, end,
     input.mode === "trial" || graceDays <= 0 ? null : new Date(end.getTime() + graceDays * 86_400_000), input.notes ?? null, actorId]);
  return r.rows[0];
}
