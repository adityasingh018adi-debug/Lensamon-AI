/** Fix-it tasks: who may see and do them, and who is told about them. */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { Auth } from "../auth/context.js";
import { tenantAiPlan } from "../ai/plan.js";

/** null = sees every location (same rule as the camera list). */
export const viewerOf = (a: Auth) => (a.permissions.has("cameras.manage") ? null : a.userId);
/** SQL: a task about a camera needs access to that camera; any other task needs access to its location. */
export const visibleTask = (param: string) => `(${param}::uuid IS NULL OR CASE WHEN t.camera_id IS NOT NULL
  THEN t.camera_id IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = ${param})
  ELSE t.branch_id IN (SELECT branch_id FROM user_visible_branches WHERE user_id = ${param}) END)`;

export const canWork = (a: Auth) => a.permissions.has("alerts.manage") || a.permissions.has("hygiene.record");
export const canManage = (a: Auth, t: { created_by: string | null }) => canWork(a) && (a.permissions.has("hygiene.manage") || t.created_by === a.userId);
/** Managers check any task. Someone else who gave the task may check it, but not their own work. */
export const canCheck = (a: Auth, t: { created_by: string | null; done_by: string | null }) =>
  a.permissions.has("hygiene.manage") || (canWork(a) && t.created_by === a.userId && t.done_by !== a.userId);

export type Person = { id: string; full_name: string; email: string; alert_email_min_priority: string; manages: boolean };
/** People who may do a task at this place. */
export async function taskPeople(c: pg.PoolClient, branchId: string, cameraId: string | null): Promise<Person[]> {
  return (await c.query(`
    SELECT u.id, u.full_name, u.email, u.alert_email_min_priority, (u.role = 'client_admin' OR u.extra_permissions ? 'hygiene.manage') AS manages
    FROM tenant_users u WHERE u.status = 'active' AND u.deleted_at IS NULL
      AND (u.role = 'client_admin' OR (u.role = 'client_viewer' AND (u.extra_permissions ? 'alerts.manage' OR u.extra_permissions ? 'hygiene.record')
        AND (u.extra_permissions ? 'cameras.manage' OR CASE WHEN $2::uuid IS NOT NULL
          THEN EXISTS (SELECT 1 FROM user_visible_cameras g WHERE g.user_id = u.id AND g.camera_id = $2)
          ELSE EXISTS (SELECT 1 FROM user_visible_branches g WHERE g.user_id = u.id AND g.branch_id = $1) END)))
    ORDER BY u.full_name`, [branchId, cameraId])).rows;
}

export const taskEvent = (c: pg.PoolClient, tenantId: string, taskId: string, actor: string | null, action: string, note: string | null = null) =>
  c.query("INSERT INTO task_events (tenant_id, task_id, actor_user_id, action, note) VALUES ($1, $2, $3, $4, $5)", [tenantId, taskId, actor, action, note]);

/** In the app (and so on their phones), and by email when the plan has it and the person did not turn it off. */
export async function tellTask(c: pg.PoolClient, tenantId: string, taskId: string, people: Person[], template: string, subject: string, body: string, appOrigin: string) {
  if (!people.length) return;
  const { email } = await tenantAiPlan(c), key = `task:${taskId}:${randomUUID()}`;
  for (const u of people) {
    await c.query(`INSERT INTO notifications (tenant_id, user_id, task_id, channel, template, subject, body, status, sent_at, dedup_key)
      VALUES ($1, $2, $3, 'in_app', $4, $5, $6, 'sent', now(), $7)`, [tenantId, u.id, taskId, template, subject.slice(0, 250), body.slice(0, 500), `${key}:in_app:${u.id}`]);
    if (email && u.alert_email_min_priority !== "none") {
      await c.query(`INSERT INTO notifications (tenant_id, user_id, task_id, channel, template, recipient, subject, body, status, next_retry_at, dedup_key)
        VALUES ($1, $2, $3, 'email', $4, $5, $6, $7, 'pending', now(), $8)`,
        [tenantId, u.id, taskId, template, u.email, `[Lensmon AI] ${subject}`.slice(0, 250), `${body}\n\nOpen the task: ${appOrigin}/app/tasks/${taskId}`, `${key}:email:${u.id}`]);
    }
  }
}

export const dueText = (d: Date | string | null) => (d ? ` Due ${new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }).format(new Date(d))}.` : "");
