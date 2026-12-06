import type { Db } from "../db.js";
import { SYSTEM_CONTEXT } from "../db.js";

export type PlatformSettings = {
  "billing.default_trial_days": number;
  "billing.grace_period_days": number;
  "billing.checkout_expiry_hours": number;
  "billing.renewal_reminder_days": number;
  "data.retention_days_after_expiry": number;
  "data.tenant_restore_window_days": number;
  "security.session_absolute_hours": number;
  "security.session_idle_minutes": number;
  "security.max_failed_logins": number;
  "security.lockout_minutes": number;
  "evidence.default_snapshot_retention_days": number;
  "alerts.grouping_window_minutes": number;
  "ai.event_retention_days": number;
  "security.require_2fa_super_admin": number;
  "privacy.notification_retention_days": number;
  "privacy.login_attempt_retention_days": number;
  "privacy.deleted_user_anonymise_days": number;
  "audit.retention_days": number;
};

const DEFAULTS: PlatformSettings = {
  "billing.default_trial_days": 14,
  "billing.grace_period_days": 7,
  "billing.checkout_expiry_hours": 24,
  "billing.renewal_reminder_days": 7,
  "data.retention_days_after_expiry": 90,
  "data.tenant_restore_window_days": 30,
  "security.session_absolute_hours": 12,
  "security.session_idle_minutes": 60,
  "security.max_failed_logins": 5,
  "security.lockout_minutes": 15,
  "evidence.default_snapshot_retention_days": 30,
  "alerts.grouping_window_minutes": 30,
  "ai.event_retention_days": 90,
  "security.require_2fa_super_admin": 1,
  "privacy.notification_retention_days": 180,
  "privacy.login_attempt_retention_days": 90,
  "privacy.deleted_user_anonymise_days": 30,
  "audit.retention_days": 730,
};

/** Small in-process cache (30 s) so settings don't cost a query per request. */
export class SettingsStore {
  private cache: { at: number; value: PlatformSettings } | null = null;
  constructor(private db: Db) {}

  async get(): Promise<PlatformSettings> {
    if (this.cache && Date.now() - this.cache.at < 30_000) return this.cache.value;
    const rows = await this.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT key, value FROM system_settings"));
    const value = { ...DEFAULTS } as Record<string, unknown>;
    for (const r of rows.rows) if (r.key in DEFAULTS) value[r.key] = r.value;
    this.cache = { at: Date.now(), value: value as PlatformSettings };
    return this.cache.value;
  }

  invalidate() {
    this.cache = null;
  }
}
