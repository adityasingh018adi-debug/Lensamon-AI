/**
 * Data exports (DPDP Act 2023 / portability): a company's data for its Client Admin, and a
 * person's own data for any signed-in user. JSON files in a ZIP. Secrets never leave: password
 * hashes, 2FA secrets, recovery codes, tokens, camera credentials, raw payment-provider payloads
 * and Lensmon AI's internal notes are left out.
 */
import { strToU8, zipSync } from "fflate";
import type pg from "pg";

/** Columns that are never exported, whatever the table. */
const SECRET_COLUMN = /(hash|secret|_enc$|token|password|^raw$|^data$|dedup_key|idempotency_key|enrollment_code)/;

function clean(rows: Record<string, unknown>[], drop: string[] = []) {
  return rows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) {
      if (SECRET_COLUMN.test(k) || drop.includes(k)) continue;
      out[k] = Buffer.isBuffer(v) ? undefined : v;
    }
    return out;
  });
}

type Part = { file: string; sql: string; drop?: string[]; note?: string };

/** Row limit per file, so one export stays a reasonable size. The README says when it was hit. */
export const EXPORT_FILE_ROW_LIMIT = 100_000;

const COMPANY_PARTS: Part[] = [
  { file: "company.json", sql: "SELECT * FROM tenants WHERE id = $1", drop: ["notes", "suspended_reason"] },
  { file: "users.json", sql: "SELECT * FROM tenant_users WHERE tenant_id = $1 ORDER BY created_at", drop: ["failed_login_count", "locked_until", "totp_last_step"] },
  { file: "branches.json", sql: "SELECT * FROM branches WHERE tenant_id = $1 ORDER BY created_at" },
  { file: "cameras.json", sql: "SELECT * FROM cameras WHERE tenant_id = $1 ORDER BY created_at",
    note: "Camera usernames and passwords are not exported. They are stored encrypted and are never shown by Lensmon AI." },
  { file: "camera_streams.json", sql: "SELECT * FROM camera_streams WHERE tenant_id = $1" },
  { file: "camera_access_grants.json", sql: "SELECT * FROM user_camera_grants WHERE tenant_id = $1" },
  { file: "location_access_grants.json", sql: "SELECT * FROM user_branch_grants WHERE tenant_id = $1" },
  { file: "edge_devices.json", sql: "SELECT * FROM edge_devices WHERE tenant_id = $1" },
  { file: "ai_rules.json", sql: "SELECT * FROM ai_rules WHERE tenant_id = $1" },
  { file: "detection_zones.json", sql: "SELECT * FROM detection_zones WHERE tenant_id = $1" },
  { file: "area_reference_photos.json", sql: "SELECT zone_id, taken_by, taken_at FROM zone_references WHERE tenant_id = $1",
    note: "The approved area photos are not included in the export; they can be seen on each camera's AI page." },
  { file: "alerts.json", sql: "SELECT * FROM alerts WHERE tenant_id = $1 ORDER BY first_seen_at DESC" },
  { file: "alert_actions.json", sql: "SELECT * FROM alert_actions WHERE tenant_id = $1 ORDER BY created_at DESC" },
  { file: "ai_events.json", sql: "SELECT * FROM ai_events WHERE tenant_id = $1 ORDER BY frame_ts DESC",
    note: "Snapshot images are not included in the export; download them from the alert pages while they are kept." },
  { file: "evidence_clips.json", sql: "SELECT * FROM event_clips WHERE tenant_id = $1 ORDER BY event_at DESC",
    note: "Clip videos are not included in the export; download them from the alert pages while they are kept." },
  { file: "evidence_settings.json", sql: "SELECT * FROM evidence_settings WHERE tenant_id = $1" },
  { file: "camera_picture_quality.json", sql: "SELECT * FROM camera_quality WHERE tenant_id = $1" },
  { file: "camera_detection_tests.json", sql: "SELECT * FROM camera_detection_tests WHERE tenant_id = $1 ORDER BY tested_at DESC" },
  { file: "camera_picture_changes.json", sql: "SELECT * FROM camera_commands WHERE tenant_id = $1 AND change IS NOT NULL ORDER BY created_at DESC" },
  { file: "notification_rules.json", sql: "SELECT * FROM notification_rules WHERE tenant_id = $1" },
  { file: "notifications.json", sql: "SELECT * FROM notifications WHERE tenant_id = $1 ORDER BY created_at DESC", drop: ["last_error"] },
  { file: "hygiene_settings.json", sql: "SELECT * FROM hygiene_settings WHERE tenant_id = $1" },
  { file: "hygiene_photo_schedules.json", sql: "SELECT * FROM hygiene_photo_schedules WHERE tenant_id = $1" },
  { file: "hygiene_photo_reviews.json", sql: "SELECT * FROM hygiene_photos WHERE tenant_id = $1 ORDER BY due_at DESC",
    note: "Hygiene photos are not included in the export; download them from the Kitchen hygiene pages while they are kept." },
  { file: "training_settings.json", sql: "SELECT * FROM training_settings WHERE tenant_id = $1" },
  { file: "training_cameras.json", sql: "SELECT * FROM training_cameras WHERE tenant_id = $1" },
  { file: "training_photo_marks.json", sql: "SELECT * FROM training_samples WHERE tenant_id = $1 ORDER BY taken_at DESC", drop: ["features"],
    note: "Training photos themselves are not included in the export." },
  { file: "clothing_check_tests.json", sql: "SELECT item, photos_with, photos_without, caught_pct, false_alarm_pct, passed, trained_at FROM clothing_models WHERE tenant_id = $1 ORDER BY item" },
  { file: "camera_outages.json", sql: "SELECT * FROM camera_outages WHERE tenant_id = $1 ORDER BY started_at DESC" },
  { file: "camera_outage_settings.json", sql: "SELECT * FROM outage_settings WHERE tenant_id = $1" },
  { file: "hygiene_checklist_items.json", sql: "SELECT * FROM hygiene_checklist_items WHERE tenant_id = $1 ORDER BY created_at" },
  { file: "hygiene_checklist_entries.json", sql: "SELECT * FROM hygiene_checklist_entries WHERE tenant_id = $1 ORDER BY done_at DESC" },
  { file: "hygiene_temperature_points.json", sql: "SELECT * FROM hygiene_temperature_points WHERE tenant_id = $1 ORDER BY created_at" },
  { file: "hygiene_temperature_logs.json", sql: "SELECT * FROM hygiene_temperature_logs WHERE tenant_id = $1 ORDER BY recorded_at DESC" },
  { file: "tasks.json", sql: "SELECT * FROM tasks WHERE tenant_id = $1 ORDER BY created_at DESC",
    note: "Task photos are not included in the export; download them from the task pages while they are kept." },
  { file: "task_history.json", sql: "SELECT * FROM task_events WHERE tenant_id = $1 ORDER BY created_at DESC" },
  { file: "camera_standard_rules.json", sql: "SELECT * FROM camera_standards WHERE tenant_id = $1" },
  { file: "camera_reviews.json", sql: "SELECT * FROM camera_reviews WHERE tenant_id = $1 ORDER BY created_at DESC" },
  { file: "phone_alert_devices.json", sql: "SELECT id, user_id, label, created_at, last_ok_at FROM push_subscriptions WHERE tenant_id = $1 ORDER BY created_at" },
  { file: "camera_daily_stats.json", sql: "SELECT * FROM camera_daily_stats WHERE tenant_id = $1 ORDER BY day" },
  { file: "usage_records.json", sql: "SELECT * FROM usage_records WHERE tenant_id = $1 ORDER BY day" },
  { file: "support_tickets.json", sql: "SELECT * FROM support_tickets WHERE tenant_id = $1 ORDER BY created_at", drop: ["assigned_to"] },
  { file: "support_messages.json",
    sql: "SELECT id, ticket_id, CASE WHEN author_kind = 'client' THEN author_user_id END AS author_user_id, author_kind, body, created_at FROM support_ticket_messages WHERE tenant_id = $1 AND NOT is_internal ORDER BY created_at" },
  { file: "subscriptions.json", sql: "SELECT * FROM subscriptions WHERE tenant_id = $1 ORDER BY created_at", drop: ["notes", "created_by"] },
  { file: "billing_orders.json", sql: "SELECT * FROM billing_orders WHERE tenant_id = $1 ORDER BY created_at" },
  { file: "invoices.json", sql: "SELECT * FROM invoices WHERE tenant_id = $1 ORDER BY created_at" },
  { file: "payments.json", sql: "SELECT * FROM payments WHERE tenant_id = $1 ORDER BY created_at", drop: ["recorded_by"] },
  { file: "audit_log.json", sql: "SELECT * FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at DESC" },
];

function readme(title: string, generatedAt: Date, notes: string[]) {
  return [
    `Lensmon AI — ${title}`,
    `Generated: ${generatedAt.toISOString()}`,
    "",
    "Each .json file holds one kind of record as a JSON array. Times are UTC (ISO 8601). Money is in paise (1/100 rupee).",
    "Ids link records across files (for example alerts.camera_id → cameras.id).",
    "",
    "Not included, by design:",
    "- passwords, two-factor secrets, recovery codes and sign-in tokens (stored only as hashes or encrypted);",
    "- camera usernames and passwords;",
    "- raw payment-provider data and Lensmon AI's internal notes.",
    ...(notes.length ? ["", "Notes:", ...notes.map((n) => `- ${n}`)] : []),
    "",
  ].join("\n");
}

async function collect(c: pg.PoolClient, parts: Part[], param: string) {
  const files: Record<string, Uint8Array> = {};
  const counts: Record<string, number> = {};
  const notes: string[] = [];
  for (const p of parts) {
    const r = await c.query(`${p.sql} LIMIT ${EXPORT_FILE_ROW_LIMIT + 1}`, [param]);
    const rows = r.rows.slice(0, EXPORT_FILE_ROW_LIMIT);
    if (r.rows.length > EXPORT_FILE_ROW_LIMIT) notes.push(`${p.file}: only the newest ${EXPORT_FILE_ROW_LIMIT} records are included.`);
    if (p.note && rows.length) notes.push(p.note);
    files[p.file] = strToU8(JSON.stringify(clean(rows, p.drop), null, 1));
    counts[p.file] = rows.length;
  }
  return { files, counts, notes };
}

export async function companyExport(c: pg.PoolClient, tenantId: string, now = new Date()) {
  const { files, counts, notes } = await collect(c, COMPANY_PARTS, tenantId);
  files["README.txt"] = strToU8(readme("company data export", now, notes));
  return { zip: Buffer.from(zipSync(files, { level: 6 })), counts };
}

/** A person's own records: their account, sessions, actions they took and messages they wrote. */
export async function personalExport(c: pg.PoolClient, userId: string, now = new Date()) {
  const parts: Part[] = [
    { file: "account.json", sql: "SELECT * FROM tenant_users WHERE id = $1", drop: ["failed_login_count", "locked_until", "totp_last_step", "extra_permissions"] },
    { file: "sessions.json", sql: "SELECT id, created_at, last_seen_at, expires_at, revoked_at, ip, user_agent FROM user_sessions WHERE user_id = $1 ORDER BY created_at DESC" },
    { file: "camera_access.json", sql: "SELECT camera_id, created_at FROM user_camera_grants WHERE user_id = $1" },
    { file: "location_access.json", sql: "SELECT branch_id, created_at FROM user_branch_grants WHERE user_id = $1" },
    { file: "notifications.json", sql: "SELECT id, channel, template, subject, body, status, sent_at, read_at, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC" },
    { file: "alert_actions.json", sql: "SELECT id, alert_id, action, note, created_at FROM alert_actions WHERE actor_user_id = $1 ORDER BY created_at DESC" },
    { file: "task_history.json", sql: "SELECT id, task_id, action, note, created_at FROM task_events WHERE actor_user_id = $1 ORDER BY created_at DESC" },
    { file: "camera_reviews.json", sql: "SELECT id, camera_id, result, reason, created_at FROM camera_reviews WHERE reviewed_by = $1 ORDER BY created_at DESC" },
    { file: "phone_alert_devices.json", sql: "SELECT id, label, created_at, last_ok_at FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at" },
    { file: "support_messages.json", sql: "SELECT id, ticket_id, body, created_at FROM support_ticket_messages WHERE author_user_id = $1 AND author_kind = 'client' AND NOT is_internal ORDER BY created_at DESC" },
    { file: "activity_log.json", sql: "SELECT action, target_type, target_id, ip, user_agent, created_at FROM audit_logs WHERE actor_user_id = $1 ORDER BY created_at DESC" },
  ];
  const { files, counts, notes } = await collect(c, parts, userId);
  files["README.txt"] = strToU8(readme("your personal data export", now,
    [...notes, "Records your company owns (cameras, alerts, reports) are in the company export, which a Client Admin can download."]));
  return { zip: Buffer.from(zipSync(files, { level: 6 })), counts };
}
