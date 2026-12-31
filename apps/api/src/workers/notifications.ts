/**
 * Alert email delivery and AI data retention (run by the worker).
 *
 * Emails are written by the API as `pending` notifications and sent here, with retries after
 * 1, 5, 15 and 60 minutes. Rows are claimed with SKIP LOCKED, so several workers never send the
 * same email twice.
 */
import type pg from "pg";
import type { Db } from "../db.js";
import { SYSTEM_CONTEXT } from "../db.js";
import type { Mailer } from "../lib/mailer.js";
import { ConsoleMailer } from "../lib/mailer.js";
import { tenantAiPlan } from "../ai/plan.js";
import { escalateAlert } from "../alerts/service.js";

const RETRY_MINUTES = [1, 5, 15, 60];
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;

type Logger = { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };

export async function sendDueEmails(db: Db, mailer: Mailer, log: Logger, batch = 25): Promise<{ sent: number; failed: number }> {
  let sent = 0, failed = 0;
  await db.tx(SYSTEM_CONTEXT, async (c: pg.PoolClient) => {
    const due = (await c.query(`
      SELECT n.id, n.user_id, n.recipient, n.subject, n.body, n.attempts, u.status AS user_status, u.deleted_at AS user_deleted
      FROM notifications n LEFT JOIN tenant_users u ON u.id = n.user_id
      WHERE n.channel = 'email' AND n.status IN ('pending', 'failed') AND n.attempts < $1
        AND coalesce(n.next_retry_at, n.created_at) <= now()
      ORDER BY n.created_at LIMIT $2 FOR UPDATE OF n SKIP LOCKED`, [MAX_ATTEMPTS, batch])).rows;
    for (const n of due) {
      const attempts = n.attempts + 1;
      // Platform-wide emails (e.g. support tickets to Super Admins) have no tenant user to check.
      if (n.user_id && (n.user_status !== "active" || n.user_deleted)) {
        await c.query("UPDATE notifications SET status = 'failed', attempts = $2, last_error = 'Recipient no longer active', next_retry_at = NULL WHERE id = $1", [n.id, MAX_ATTEMPTS]);
        failed++;
        continue;
      }
      if (!mailer.delivers && !(mailer instanceof ConsoleMailer)) {
        await c.query("UPDATE notifications SET status = 'failed', attempts = $2, last_error = 'Email delivery is not configured', next_retry_at = NULL WHERE id = $1", [n.id, MAX_ATTEMPTS]);
        failed++;
        continue;
      }
      try {
        await mailer.send({ to: n.recipient, subject: n.subject, text: n.body });
        await c.query("UPDATE notifications SET status = 'sent', attempts = $2, sent_at = now(), last_error = NULL, next_retry_at = NULL WHERE id = $1", [n.id, attempts]);
        sent++;
      } catch (err) {
        const wait = RETRY_MINUTES[attempts - 1];
        await c.query(
          `UPDATE notifications SET status = 'failed', attempts = $2, last_error = $3,
                  next_retry_at = CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(mins => $4::int) END WHERE id = $1`,
          [n.id, attempts, String((err as Error).message ?? err).slice(0, 300), wait ?? null]);
        failed++;
        log.warn({ notificationId: n.id, attempts, err: (err as Error).message }, "alert email failed");
      }
    }
  });
  return { sent, failed };
}

/**
 * Tells all Client Admins again when a critical (or high, if chosen) alert got no reaction in time. Once per alert.
 * Alerts from before the setting was made, or older than a day, are left alone: turning this on never sends a flood of old news.
 */
export async function escalateDue(db: Db, appOrigin: string, log: Logger, limit = 100): Promise<number> {
  const due = (await db.tx(SYSTEM_CONTEXT, (c) => c.query(`
    SELECT al.id, al.tenant_id FROM alerts al JOIN tenants t ON t.id = al.tenant_id
    WHERE al.status IN ('open', 'notified') AND al.escalated_at IS NULL AND t.status = 'active' AND t.deleted_at IS NULL
      AND al.created_at > greatest(now() - interval '1 day', t.escalate_since)
      AND al.created_at <= now() - make_interval(mins => CASE al.priority WHEN 'critical' THEN t.escalate_critical_min WHEN 'high' THEN t.escalate_high_min END)
    ORDER BY al.created_at LIMIT $1`, [limit]))).rows as { id: string; tenant_id: string }[];
  let n = 0;
  for (const al of due) {
    try {
      if (await db.tx({ tenantId: al.tenant_id, userId: null, isPlatformAdmin: false }, async (c) => escalateAlert(c, al.tenant_id, al.id, { email: (await tenantAiPlan(c)).email, appOrigin }))) n++;
    } catch (err) { log.warn({ alertId: al.id, err: (err as Error).message }, "alert escalation failed"); } // the next run tries again
  }
  return n;
}

/** Deletes expired snapshots and AI events older than the retention setting. Alerts are kept. */
export async function pruneAiData(db: Db, eventRetentionDays: number): Promise<{ snapshots: number; events: number }> {
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    const snapshots = (await c.query("DELETE FROM media_objects WHERE expires_at < now()")).rowCount ?? 0;
    const events = (await c.query("DELETE FROM ai_events WHERE created_at < now() - make_interval(days => $1)", [eventRetentionDays])).rowCount ?? 0;
    return { snapshots, events };
  });
}
