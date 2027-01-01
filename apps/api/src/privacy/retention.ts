/**
 * Retention and deletion (run by the worker's "privacy" queue every hour).
 *
 * - Deleted companies are purged once their restore window (`purge_after`) has passed:
 *   operational data (cameras, alerts, AI events, snapshots, users' personal details, support
 *   tickets, …) is deleted. Tax records (subscriptions, billing orders, invoices, payments) are
 *   kept, as the law requires, with the company's legal name and GSTIN. Audit logs are kept until
 *   their own retention ends.
 * - Users removed from a company are anonymised after `privacy.deleted_user_anonymise_days`.
 * - Old notifications, login attempts, sessions, sign-in challenges, reset links and audit logs are
 *   pruned by their retention settings.
 *
 * Expired (unpaid) companies are NOT purged automatically: they are listed for the Super Admin,
 * who decides (see GET /api/platform/privacy/retention).
 */
import type pg from "pg";
import type { Db } from "../db.js";
import { SYSTEM_CONTEXT } from "../db.js";
import { forgetDevices } from "../push/service.js";
import type { PlatformSettings } from "../lib/settings.js";

/** Operational tables deleted when a company is purged, children first. */
const PURGE_TABLES = [
  "training_samples", "training_cameras", "training_settings", "clothing_models", "camera_outages", "outage_settings",
  "hygiene_temperature_logs", "hygiene_temperature_points", "hygiene_checklist_entries", "hygiene_checklist_items",
  "hygiene_photos", "hygiene_photo_schedules", "hygiene_settings", "hygiene_events", "camera_placements",
  "camera_commands", "camera_detection_tests", "camera_quality", "event_clips", "evidence_settings", "ai_events", "alert_actions", "notifications", "push_subscriptions", "camera_reviews", "camera_standards", "task_events", "tasks", "media_objects", "recordings_metadata", "alerts",
  "zone_references", "ai_rules", "detection_zones", "notification_rules", "camera_daily_stats", "camera_health", "camera_streams",
  "camera_credentials", "user_camera_grants", "user_branch_grants", "user_camera_favourites", "cameras", "edge_devices", "branches",
  "support_ticket_messages", "support_tickets", "usage_records",
  "user_sessions", "password_reset_tokens", "mfa_recovery_codes",
] as const;

/** Tables kept after a purge (tax and accounting records). */
export const KEPT_AFTER_PURGE = [
  "subscriptions", "billing_orders", "invoices", "payments", "coupon_redemptions", "billing_reminders", "audit_logs",
] as const;

const ANONYMISE_USER = `
  UPDATE tenant_users SET
    email = 'deleted-' || id || '@anonymised.invalid', full_name = 'Deleted user', phone = NULL,
    password_hash = NULL, totp_enabled = false, totp_secret_enc = NULL, totp_pending_enc = NULL, totp_last_step = NULL,
    totp_enabled_at = NULL, extra_permissions = '[]', is_owner = false, position = NULL, status = 'disabled',
    deleted_at = coalesce(deleted_at, now()), anonymised_at = now()`;

export async function purgeTenant(c: pg.PoolClient, tenantId: string) {
  const deleted: Record<string, number> = {};
  for (const t of PURGE_TABLES) {
    const r = await c.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [tenantId]);
    if (r.rowCount) deleted[t] = r.rowCount;
  }
  await c.query("DELETE FROM mfa_challenges WHERE user_id IN (SELECT id FROM tenant_users WHERE tenant_id = $1)", [tenantId]);
  const users = await c.query(`${ANONYMISE_USER} WHERE tenant_id = $1 AND anonymised_at IS NULL`, [tenantId]);
  deleted.users_anonymised = users.rowCount ?? 0;
  await c.query(
    `UPDATE tenants SET contact_name = NULL, contact_email = NULL, contact_phone = NULL, notes = NULL, require_2fa = false,
       purged_at = now() WHERE id = $1`, [tenantId]);
  return deleted;
}

export async function runRetention(db: Db, s: PlatformSettings) {
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    const out: Record<string, unknown> = {};

    const due = (await c.query(
      "SELECT id FROM tenants WHERE deleted_at IS NOT NULL AND purged_at IS NULL AND purge_after IS NOT NULL AND purge_after < now() ORDER BY purge_after LIMIT 5")).rows;
    const purged: Record<string, unknown> = {};
    for (const t of due) {
      purged[t.id] = await purgeTenant(c, t.id);
      await c.query(
        "INSERT INTO audit_logs (tenant_id, actor_role, action, target_type, target_id, metadata) VALUES ($1::uuid, 'system', 'privacy.tenant_purged', 'tenant', $1::text, $2)",
        [t.id, { deleted: purged[t.id], kept: KEPT_AFTER_PURGE }]);
    }
    out.tenantsPurged = due.length;

    const users = await c.query(
      `${ANONYMISE_USER} WHERE deleted_at IS NOT NULL AND anonymised_at IS NULL AND deleted_at < now() - make_interval(days => $1) RETURNING id, tenant_id`,
      [s["privacy.deleted_user_anonymise_days"]]);
    for (const u of users.rows) {
      await c.query("DELETE FROM mfa_recovery_codes WHERE user_id = $1", [u.id]);
      await forgetDevices(c, u.id);
      await c.query(
        "INSERT INTO audit_logs (tenant_id, actor_role, action, target_type, target_id) VALUES ($1, 'system', 'privacy.user_anonymised', 'user', $2)",
        [u.tenant_id, u.id]);
    }
    out.usersAnonymised = users.rowCount;

    out.notifications = (await c.query(
      "DELETE FROM notifications WHERE status <> 'pending' AND created_at < now() - make_interval(days => $1)",
      [s["privacy.notification_retention_days"]])).rowCount;
    out.sessions = (await c.query(
      "DELETE FROM user_sessions WHERE expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days'")).rowCount;
    out.resetLinks = (await c.query("DELETE FROM password_reset_tokens WHERE expires_at < now() - interval '7 days'")).rowCount;
    out.mfaChallenges = (await c.query("DELETE FROM mfa_challenges WHERE expires_at < now() - interval '1 day'")).rowCount;
    out.loginAttempts = Number((await c.query("SELECT prune_login_attempts($1) AS n", [s["privacy.login_attempt_retention_days"]])).rows[0].n);
    out.auditLogs = Number((await c.query("SELECT prune_audit_logs($1) AS n", [s["audit.retention_days"]])).rows[0].n);
    return out;
  });
}

/** Companies whose subscription ended longer ago than `data.retention_days_after_expiry` (for review, not auto-deleted). */
export async function retentionReview(c: pg.PoolClient, retentionDays: number) {
  return (await c.query(`
    SELECT t.id, t.name, t.status, s.plan_name, s.effective_status, s.current_period_end AS ended_at,
           (now()::date - s.current_period_end::date) AS days_since_end
    FROM tenants t JOIN current_subscriptions s ON s.tenant_id = t.id
    WHERE t.deleted_at IS NULL AND s.effective_status IN ('expired', 'cancelled', 'inactive', 'suspended')
      AND s.current_period_end < now() - make_interval(days => $1)
    ORDER BY s.current_period_end`, [retentionDays])).rows;
}
