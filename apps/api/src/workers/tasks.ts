import { SYSTEM_CONTEXT, type Db } from "../db.js";
import { dueText, taskEvent, taskPeople, tellTask } from "../tasks/service.js";

/** Once per due time: tells the responsible person and whoever gave the task (or the managers, when nobody has it). */
export async function remindOverdueTasks(db: Db, appOrigin: string, log: { warn: (o: object, m?: string) => void }, limit = 100): Promise<number> {
  const due = (await db.tx(SYSTEM_CONTEXT, (c) => c.query(`SELECT k.id, k.tenant_id FROM tasks k JOIN tenants t ON t.id = k.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
    WHERE k.status = 'open' AND k.reminded_at IS NULL AND k.due_at < now() ORDER BY k.due_at LIMIT $1`, [limit]))).rows;
  let n = 0;
  for (const d of due) {
    try {
      n += await db.tx({ tenantId: d.tenant_id, userId: null, isPlatformAdmin: false }, async (c) => {
        const t = (await c.query(`UPDATE tasks t SET reminded_at = now() FROM branches b WHERE t.id = $1 AND b.id = t.branch_id AND t.status = 'open' AND t.reminded_at IS NULL AND t.due_at < now()
          RETURNING t.title, t.due_at, t.branch_id, t.camera_id, t.assigned_to, t.created_by, b.name AS branch`, [d.id])).rows[0];
        if (!t) return 0;
        const people = (await taskPeople(c, t.branch_id, t.camera_id)).filter((p) => p.id === t.assigned_to || p.id === t.created_by || (!t.assigned_to && p.manages));
        await tellTask(c, d.tenant_id, d.id, people, "task.overdue", `Task is late: ${t.title}`, `Not finished yet at ${t.branch}.${dueText(t.due_at)}`, appOrigin);
        await taskEvent(c, d.tenant_id, d.id, null, "overdue");
        return 1;
      });
    } catch (err) { log.warn({ taskId: d.id, err: (err as Error).message }, "task reminder failed"); } // the next run tries again
  }
  return n;
}
