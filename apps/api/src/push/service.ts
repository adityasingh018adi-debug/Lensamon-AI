/** Phone alerts: this installation's key, a person's devices, and delivery of in-app notifications to them. */
import type pg from "pg";
import { SYSTEM_CONTEXT, type Db } from "../db.js";
import { PRIORITY_RANK } from "../alerts/service.js";
import type { CredentialVault } from "../security/credentials.js";
import { newPushKeys, sendPush, type PushKeys, type PushSend } from "./webpush.js";

const AAD = "push-server-key";
/** Reads the key, making it on first use. All API and worker instances share it. */
export async function pushKeys(db: Db, vault: CredentialVault): Promise<PushKeys> {
  return db.tx(SYSTEM_CONTEXT, async (c) => {
    const read = async () => (await c.query("SELECT public_key, ciphertext, iv, auth_tag, key_version FROM push_server_key")).rows[0];
    let r = await read();
    if (!r) {
      const k = newPushKeys(), s = vault.seal(k.privateKey, AAD);
      await c.query("INSERT INTO push_server_key (public_key, ciphertext, iv, auth_tag, key_version) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
        [k.publicKey, s.ciphertext, s.iv, s.authTag, s.keyVersion]);
      r = await read();
    }
    return { publicKey: r.public_key, privateKey: vault.open({ ciphertext: r.ciphertext, iv: r.iv, authTag: r.auth_tag, keyVersion: r.key_version }, AAD) };
  });
}
/** For encryption key rotation: re-seals the key when it is under an older version. */
export async function resealPushKey(c: pg.PoolClient, vault: CredentialVault, dryRun: boolean): Promise<number> {
  const r = (await c.query("SELECT ciphertext, iv, auth_tag, key_version FROM push_server_key WHERE key_version <> $1 FOR UPDATE", [vault.currentVersion])).rows[0];
  if (!r) return 0;
  if (!dryRun) {
    const s = vault.seal(vault.open({ ciphertext: r.ciphertext, iv: r.iv, authTag: r.auth_tag, keyVersion: r.key_version }, AAD), AAD);
    await c.query("UPDATE push_server_key SET ciphertext = $1, iv = $2, auth_tag = $3, key_version = $4", [s.ciphertext, s.iv, s.authTag, s.keyVersion]);
  }
  return 1;
}

/**
 * Turns phone alerts off when someone signs out on purpose, or when access is reset (new password, 2FA, role, removal).
 * A session that only ran out by idleness keeps them: that is the normal state of a phone in a pocket.
 */
export const forgetDevices = (c: pg.PoolClient, userId: string, keepSessionId: string | null = null) =>
  c.query("DELETE FROM push_subscriptions WHERE user_id = $1 AND ($2::uuid IS NULL OR session_id IS DISTINCT FROM $2)", [userId, keepSessionId]);

/** Where a notification leads in the app. */
export function notificationHref(n: { template: string; alert_id: string | null; task_id: string | null }): string {
  if (n.task_id) return `/app/tasks/${n.task_id}`;
  if (n.alert_id) return `/app/alerts/${n.alert_id}`;
  if (n.template === "summary.morning") return "/app/summary";
  if (n.template.startsWith("camera.")) return "/app/health";
  if (n.template.startsWith("hygiene.")) return "/app/hygiene";
  return n.template === "push.test" ? "/app/settings" : "/app/alerts";
}

const MAX_TRIES = 5;
type Log = { warn: (o: object, m?: string) => void };

/**
 * Sends new in-app notifications to the person's phones and computers. Each row is claimed before sending, so two workers
 * never send it twice. When a push service has a problem it is tried again; the browser replaces a message it already
 * showed (same tag). Nothing older than 15 minutes, and nothing the person has already read, is sent.
 */
export async function deliverPushes(db: Db, vault: CredentialVault, appOrigin: string, log: Log, send: PushSend = sendPush): Promise<{ sent: number; failed: number }> {
  const { rows, devices } = await db.tx(SYSTEM_CONTEXT, async (c) => {
    const rows = (await c.query(`
      UPDATE notifications SET push_next_at = now() + interval '1 minute', push_attempts = push_attempts + 1
      WHERE id IN (SELECT id FROM notifications WHERE channel = 'in_app' AND push_next_at <= now() ORDER BY push_next_at LIMIT 100 FOR UPDATE SKIP LOCKED)
      RETURNING id, user_id, alert_id, task_id, template, subject, body, push_attempts, (read_at IS NULL AND created_at > now() - interval '15 minutes') AS fresh`)).rows;
    const devices = rows.length ? (await c.query(`
      SELECT p.id, p.user_id, p.endpoint, p.p256dh, p.auth_secret, u.push_min_priority FROM push_subscriptions p
      JOIN tenant_users u ON u.id = p.user_id AND u.status = 'active' AND u.deleted_at IS NULL
      JOIN tenants t ON t.id = p.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
      WHERE p.user_id = ANY($1::uuid[])`, [[...new Set(rows.map((r) => r.user_id))]])).rows : [];
    const alerts = [...new Set(rows.filter((r) => r.template === "alert.new").map((r) => r.alert_id))];
    const priority = new Map(alerts.length ? (await c.query("SELECT id, priority FROM alerts WHERE id = ANY($1::uuid[])", [alerts])).rows.map((a) => [a.id, a.priority]) : []);
    return { rows: rows.map((r) => ({ ...r, priority: r.template === "alert.new" ? priority.get(r.alert_id) ?? null : null })), devices };
  });
  if (!rows.length) return { sent: 0, failed: 0 };

  const jobs = rows.filter((r) => r.fresh).flatMap((n) => devices
    .filter((d) => d.user_id === n.user_id && (!n.priority || PRIORITY_RANK[n.priority]! <= PRIORITY_RANK[d.push_min_priority]!)).map((d) => ({ n, d })));
  const again = new Set<string>(), gone = new Set<string>(), ok = new Set<string>(), errors = new Map<string, string>();
  let sent = 0, failed = 0;
  if (jobs.length) {
    const keys = await pushKeys(db, vault);
    const one = async ({ n, d }: (typeof jobs)[number]) => {
      const payload = JSON.stringify({ title: String(n.subject).slice(0, 120), body: String(n.body ?? "").slice(0, 240), url: notificationHref(n), tag: n.id });
      const r = await send({ endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth_secret }, payload, { keys, subject: appOrigin, urgent: n.priority !== "low" && n.template !== "summary.morning" })
        .catch((e: Error) => ({ result: "failed" as const, detail: e.message }));
      if (r.result === "sent") { sent++; ok.add(d.id); return; }
      failed++;
      if (r.result === "gone") { gone.add(d.id); return; }
      errors.set(d.id, (r.detail ?? "Not delivered").slice(0, 200));
      if (r.result === "retry" && n.push_attempts < MAX_TRIES) again.add(n.id);
      log.warn({ notificationId: n.id, attempt: n.push_attempts, detail: r.detail }, "phone alert not delivered");
    };
    for (let i = 0; i < jobs.length; i += 20) await Promise.all(jobs.slice(i, i + 20).map(one));
  }
  await db.tx(SYSTEM_CONTEXT, async (c) => {
    await c.query("UPDATE notifications SET push_next_at = CASE WHEN id = ANY($2::uuid[]) THEN now() + make_interval(secs => 5 * 2 ^ push_attempts) END WHERE id = ANY($1::uuid[])", [rows.map((r) => r.id), [...again]]);
    if (gone.size) await c.query("DELETE FROM push_subscriptions WHERE id = ANY($1::uuid[])", [[...gone]]);
    if (ok.size) await c.query("UPDATE push_subscriptions SET last_ok_at = now(), last_error = NULL WHERE id = ANY($1::uuid[])", [[...ok]]);
    for (const [id, e] of errors) await c.query("UPDATE push_subscriptions SET last_error = $2 WHERE id = $1", [id, e]);
  });
  return { sent, failed };
}
