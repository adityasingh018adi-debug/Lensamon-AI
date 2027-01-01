/** "Train and test" on the Teach AI page (run by the worker once a minute): reads the marked photos, learns and tests every item. */
import { SYSTEM_CONTEXT, type Db } from "../db.js";
import { CLOTHING, markSql, type Clothing, type ClothingAi } from "../ai/clothing.js";
import { readPhoto } from "../hygiene/service.js";
import type { ObjectStore } from "../storage/objects.js";

const BYTES = 3 * 768 * 2;
/** Long enough for hundreds of photos, short enough that collecting new photos is not held up. */
const BUDGET_MS = 45_000;

export async function trainClothing(d: { db: Db; objects: ObjectStore | null; ai: ClothingAi | null; log: { warn: (o: object, m?: string) => void } }, budget = BUDGET_MS): Promise<{ photos: number; tested: number }> {
  const out = { photos: 0, tested: 0 };
  if (!d.ai) return out;
  const due = (await d.db.tx(SYSTEM_CONTEXT, (c) => c.query(`SELECT s.tenant_id, s.test_requested_at::text AS token, s.test_requested_at FROM training_settings s JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
    WHERE s.test_requested_at IS NOT NULL ORDER BY s.test_requested_at LIMIT 1`))).rows[0];
  if (!due) return out;
  // Text, because a JavaScript date drops the microseconds and would never match.
  const ctx = { tenantId: due.tenant_id as string, userId: null, isPlatformAdmin: false };
  const finish = (error: string | null) => d.db.tx(ctx, (c) => c.query(
    "UPDATE training_settings SET test_requested_at = NULL, tested_at = now(), test_error = $2 WHERE test_requested_at = $1::timestamptz", [due.token, error]));
  const until = Date.now() + budget;
  try {
    // 1. Photos AI has not looked at yet. An updated model looks at all of them again.
    let model: string | null = null;
    for (;;) {
      const p = (await d.db.tx(ctx, (c) => c.query(`SELECT id, media_key, features_model FROM training_samples WHERE labelled_at IS NOT NULL AND (features IS NULL OR $1::text IS NOT NULL AND features_model <> $1)
        ORDER BY taken_at, id LIMIT 1`, [model]))).rows[0];
      if (!p) {
        if (model) break;
        // Nothing new: read one known photo again to learn which model is installed now.
        const any = (await d.db.tx(ctx, (c) => c.query("SELECT id, media_key FROM training_samples WHERE features IS NOT NULL LIMIT 1"))).rows[0];
        const jpeg = any && await d.db.tx(ctx, (c) => readPhoto(c, any.media_key, d.objects));
        if (!jpeg) break;
        model = (await d.ai.features(jpeg)).model;
        continue;
      }
      if (Date.now() > until) return out; // goes on next minute
      const jpeg = await d.db.tx(ctx, (c) => readPhoto(c, p.media_key, d.objects));
      if (!jpeg) { await d.db.tx(ctx, (c) => c.query("DELETE FROM training_samples WHERE id = $1", [p.id])); continue; }
      const f = await d.ai.features(jpeg);
      if (f.features.length !== BYTES) throw new Error("unexpected feature size");
      model = f.model;
      await d.db.tx(ctx, (c) => c.query("UPDATE training_samples SET features = $2, features_model = $3 WHERE id = $1", [p.id, f.features, f.model]));
      out.photos++;
    }

    // 2. Learn and test. Photos of one camera and hour stay together, so the test never uses near-copies.
    const rows = (await d.db.tx(ctx, (c) => c.query(`SELECT features, camera_id || ':' || to_char(taken_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24') AS grp, ${CLOTHING.map((i) => `${markSql(i)} AS m_${i}`).join(", ")}
      FROM training_samples WHERE labelled_at IS NOT NULL AND features IS NOT NULL AND features_model = $1 ORDER BY taken_at, id`, [model]))).rows;
    const result = rows.length ? await d.ai.train({ features: Buffer.concat(rows.map((r) => r.features)), groups: rows.map((r) => r.grp),
      items: Object.fromEntries(CLOTHING.map((i) => [i, rows.map((r) => r[`m_${i}`])])) }) : {};
    let sameTime = false;
    await d.db.tx(ctx, async (c) => {
      // Everything was deleted while AI was learning: keep nothing.
      if (!(await c.query("SELECT 1 FROM training_settings WHERE test_requested_at = $1::timestamptz FOR UPDATE", [due.token])).rowCount) return;
      for (const [item, r] of Object.entries(result) as [Clothing, NonNullable<(typeof result)[Clothing]>][]) {
        if ("error" in r) { sameTime ||= r.error === "same_time"; continue; }
        out.tested++;
        await c.query(`INSERT INTO clothing_models (tenant_id, item, photos_with, photos_without, caught_pct, false_alarm_pct, passed, features_model, weights)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (tenant_id, item) DO UPDATE SET version = gen_random_uuid(), photos_with = $3, photos_without = $4,
            caught_pct = $5, false_alarm_pct = $6, passed = $7, features_model = $8, weights = $9, trained_at = now()`,
        [due.tenant_id, item, r.with, r.without, r.caughtPct, r.falseAlarmPct, r.passed, model, JSON.stringify(r.weights)]);
      }
    });
    await finish(out.tested ? null : sameTime ? "The photos come from too few different times. Collect them on at least 5 different hours or days, with and without the item."
      : "There are not enough marked photos yet.");
  } catch (e) {
    d.log.warn({ tenantId: due.tenant_id, err: (e as Error).message }, "clothing test failed");
    // The AI engine may be restarting: try for 15 minutes, then say so.
    if (Date.now() - new Date(due.test_requested_at).getTime() > 15 * 60_000) await finish("The AI engine did not answer. Try again later.");
  }
  return out;
}
