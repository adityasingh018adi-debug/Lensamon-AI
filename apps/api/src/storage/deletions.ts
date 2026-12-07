/**
 * Deletes objects whose media_objects rows are gone (expired, camera deleted, company purged).
 * The database trigger queues them in storage_deletions; this drains the queue in batches and
 * retries failures with backoff, so a storage outage delays deletion but never forgets it.
 */
import type { Db } from "../db.js";
import { SYSTEM_CONTEXT } from "../db.js";
import type { ObjectStore } from "./objects.js";

export async function drainStorageDeletions(db: Db, store: ObjectStore | null, batch = 500): Promise<{ deleted: number; failed: number; waiting: number }> {
  let deleted = 0, failed = 0;
  if (store) {
    for (let round = 0; round < 20; round++) {
      const rows = (await db.tx(SYSTEM_CONTEXT, (c) => c.query<{ id: string; object_key: string }>(
        "SELECT id, object_key FROM storage_deletions WHERE next_try_at <= now() ORDER BY id LIMIT $1", [batch]))).rows;
      if (!rows.length) break;
      let errors: { key: string; error: string }[];
      try {
        errors = await store.deleteMany(rows.map((r) => r.object_key));
      } catch (err) {
        errors = rows.map((r) => ({ key: r.object_key, error: (err as Error).message }));
      }
      const bad = new Map(errors.map((e) => [e.key, e.error]));
      const okIds = rows.filter((r) => !bad.has(r.object_key)).map((r) => r.id);
      const badRows = rows.filter((r) => bad.has(r.object_key));
      await db.tx(SYSTEM_CONTEXT, async (c) => {
        if (okIds.length) await c.query("DELETE FROM storage_deletions WHERE id = ANY($1::bigint[])", [okIds]);
        for (const r of badRows) {
          await c.query(
            `UPDATE storage_deletions SET attempts = attempts + 1, last_error = left($2, 500),
               next_try_at = now() + make_interval(mins => least(1440, power(2, least(attempts, 10))::int)) WHERE id = $1`,
            [r.id, bad.get(r.object_key)]);
        }
      });
      deleted += okIds.length;
      failed += badRows.length;
      if (badRows.length || rows.length < batch) break;
    }
  }
  const waiting = Number((await db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT count(*)::int AS n FROM storage_deletions"))).rows[0].n);
  return { deleted, failed, waiting };
}
