import type pg from "pg";

export type AuditEntry = {
  tenantId: string | null;
  actorUserId: string | null;
  actorRole?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
};

/** Writes inside the caller's transaction, so the audit row commits or rolls back with the change. */
export async function audit(c: pg.PoolClient, e: AuditEntry): Promise<void> {
  await c.query(
    `INSERT INTO audit_logs (tenant_id, actor_user_id, actor_role, action, target_type, target_id, ip, user_agent, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [e.tenantId, e.actorUserId, e.actorRole ?? null, e.action, e.targetType ?? null, e.targetId ?? null,
     e.ip ?? null, e.userAgent?.slice(0, 400) ?? null, e.metadata ?? {}],
  );
}
