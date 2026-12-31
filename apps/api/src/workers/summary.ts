import { SYSTEM_CONTEXT, type Db } from "../db.js";
import { SEES_ALL, sendSummary, SUMMARY_AT, type Reader } from "../summary/service.js";
import { istDay } from "./rollup.js";

/** Yesterday's summary at each person's own time (India). After a worker stop it is still sent for up to three hours, then skipped. */
export async function sendMorningSummaries(db: Db, appOrigin: string, log: { warn: (o: object, m?: string) => void }, now = new Date(), limit = 200): Promise<number> {
  const day = istDay(now, -1), key = `summary:${day}`;
  const time = (ms: number) => new Date(now.getTime() + 5.5 * 3600_000 + ms).toISOString().slice(11, 16);
  const to = time(0), from = time(-3 * 3600_000) > to ? "00:00" : time(-3 * 3600_000); // never reaches back past midnight
  const due = (await db.tx(SYSTEM_CONTEXT, (c) => c.query(`
    SELECT u.id, u.tenant_id, u.email, u.summary_email, ${SEES_ALL} AS sees_all
    FROM tenant_users u JOIN tenants t ON t.id = u.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
    WHERE u.status = 'active' AND u.deleted_at IS NULL AND ${SUMMARY_AT} > $1 AND ${SUMMARY_AT} <= $2
      AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.tenant_id = u.tenant_id AND n.dedup_key = $3 || ':in_app:' || u.id)
    ORDER BY u.id LIMIT $4`, [from === "00:00" ? "" : from, to, key, limit]))).rows as (Reader & { tenant_id: string })[];
  let n = 0;
  for (const u of due) {
    try {
      if (await db.tx({ tenantId: u.tenant_id, userId: null, isPlatformAdmin: false }, (c) => sendSummary(c, u.tenant_id, u, day, key, appOrigin, now))) n++;
    } catch (err) { log.warn({ userId: u.id, err: (err as Error).message }, "morning summary failed"); } // the next run tries again
  }
  return n;
}
