/**
 * Which AI rule types a subscription allows, derived from the plan's feature list (editable by the
 * Super Admin in Plans). Nothing here is a hard-coded limit: it is the meaning of each feature flag.
 */
import type pg from "pg";

export const RULE_TYPES = ["person", "vehicle", "intrusion", "loitering", "tamper", "obstruction"] as const;
export type RuleType = (typeof RULE_TYPES)[number];

const FEATURE_TYPES: Record<string, readonly RuleType[]> = {
  ai_person_detection: ["person"],
  ai_vehicle_detection: ["vehicle"],
  ai_intrusion: ["intrusion"],
  ai_loitering: ["loitering"],
  ai_tamper: ["tamper", "obstruction"],
  // Enterprise / custom plans
  everything_in_business: RULE_TYPES,
  custom_ai_rules: RULE_TYPES,
  ai_all: RULE_TYPES,
};

export function allowedRuleTypes(features: unknown): RuleType[] {
  const set = new Set<RuleType>();
  for (const f of Array.isArray(features) ? features : []) for (const t of FEATURE_TYPES[String(f)] ?? []) set.add(t);
  return RULE_TYPES.filter((t) => set.has(t));
}

export function emailAlertsAllowed(features: unknown): boolean {
  const f = Array.isArray(features) ? features.map(String) : [];
  return f.includes("email_alerts") || f.includes("everything_in_business");
}

/** The caller's subscription, in its own tenant context (RLS). */
export async function tenantAiPlan(c: pg.PoolClient) {
  const s = (await c.query(`
    SELECT cs.effective_status, p.features FROM current_subscriptions cs JOIN subscription_plans p ON p.id = cs.plan_id`)).rows[0];
  const active = !!s && ["active", "trialing", "past_due"].includes(s.effective_status);
  return { active, status: s?.effective_status ?? null, types: active ? allowedRuleTypes(s.features) : [], email: active && emailAlertsAllowed(s?.features) };
}
