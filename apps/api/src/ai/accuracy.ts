/** How often each rule is right, from people's own marks, and one better setting for a rule that is often wrong. */
import type pg from "pg";

/** Fewer marks than this say nothing reliable, so no percentage is shown. */
export const MIN_MARKS = 10;
const SUGGEST_MARKS = 5, SUGGEST_FALSE = 0.4;

export type Suggestion = { field: "confidenceThreshold" | "minDurationSec" | "minChangedPct"; from: number; to: number;
  /** Counted on the alerts already marked. Null: the effect cannot be known before trying. */
  measured: { stops: number; falseAlarms: number; loses: number; real: number } | null };
type Rule = { detection_type: string; confidence_threshold: number; min_duration_sec: number; params: { minChangedPct?: number } };

export function suggest(r: Rule, marked: { real: boolean; confidence: number | null }[]): Suggestion | null {
  const wrong = marked.filter((m) => !m.real), right = marked.filter((m) => m.real);
  if (marked.length < SUGGEST_MARKS || wrong.length / marked.length < SUGGEST_FALSE) return null;
  const type = r.detection_type;
  if (type === "ppe" || type === "hand_hygiene") return null; // better with more marked photos, not with a setting
  if (["person", "vehicle", "intrusion", "loitering"].includes(type)) {
    for (let t = Math.floor(r.confidence_threshold * 20 + 1.0001) / 20; t <= 0.851; t += 0.05) {
      const to = Math.round(t * 100) / 100;
      const stops = wrong.filter((m) => (m.confidence ?? 1) < to).length, loses = right.filter((m) => (m.confidence ?? 1) < to).length;
      if (stops >= wrong.length / 2 && loses <= right.length * 0.1) return { field: "confidenceThreshold", from: r.confidence_threshold, to, measured: { stops, falseAlarms: wrong.length, loses, real: right.length } };
    }
  }
  if (type === "area_check") {
    const from = r.params.minChangedPct ?? 10, to = Math.min(80, Math.max(from + 5, Math.round(from * 1.5)));
    return to > from ? { field: "minChangedPct", from, to, measured: null } : null;
  }
  const from = r.min_duration_sec, to = Math.min(3600, from < 2 ? 3 : from * 2);
  return to > from ? { field: "minDurationSec", from, to, measured: null } : null;
}

/** Every rule that raised an alert in the last 30 days. Suggestions count only alerts since the rule was last changed. */
export async function ruleAccuracy(c: pg.PoolClient, ruleId: string | null = null) {
  const rows = (await c.query(`
    SELECT r.id, r.name, r.detection_type, r.confidence_threshold::float AS confidence_threshold, r.min_duration_sec, r.params, r.is_enabled, cam.id AS camera_id, cam.name AS camera,
      count(*)::int AS alerts, count(*) FILTER (WHERE al.verification = 'confirmed')::int AS real, count(*) FILTER (WHERE al.verification = 'false_positive')::int AS wrong,
      coalesce(jsonb_agg(jsonb_build_object('real', al.verification = 'confirmed', 'confidence', al.max_confidence)) FILTER (WHERE al.verification <> 'unverified' AND al.first_seen_at > r.updated_at), '[]') AS marked
    FROM alerts al JOIN ai_rules r ON r.id = al.rule_id AND r.deleted_at IS NULL JOIN cameras cam ON cam.id = r.camera_id AND cam.deleted_at IS NULL
    WHERE al.first_seen_at > now() - interval '30 days' AND ($1::uuid IS NULL OR r.id = $1)
    GROUP BY r.id, cam.id ORDER BY count(*) FILTER (WHERE al.verification = 'false_positive') DESC, count(*) DESC, cam.name LIMIT 300`, [ruleId])).rows;
  return rows.map(({ marked, confidence_threshold, min_duration_sec, params, ...r }) => ({ ...r, unmarked: r.alerts - r.real - r.wrong,
    rightPct: r.real + r.wrong >= MIN_MARKS ? Math.round((100 * r.real) / (r.real + r.wrong)) : null,
    suggestion: r.is_enabled ? suggest({ detection_type: r.detection_type, confidence_threshold, min_duration_sec, params }, marked) : null }));
}
