/**
 * "Cameras stopped": tells people within minutes when video, or the AI checking it, stops. Run once a minute.
 *
 * Cameras of one location that stop together are one message, not one each. One reminder follows after an hour, and a
 * message when everything works again. A camera must stay up for a few minutes before its outage ends, so a shaky
 * connection does not send a message every time it drops.
 */
import type pg from "pg";
import { SYSTEM_CONTEXT, type Db } from "../db.js";
import { allowedRuleTypes, emailAlertsAllowed } from "../ai/plan.js";

const STEADY_MIN = 3, REMIND_MIN = 60, AI_SILENT_MIN = 5;
const DOWN = ["offline", "auth_failed", "error"];
type Row = { id: string; camera_id: string; name: string; branch_id: string; branch: string; kind: "video" | "ai"; started_at: Date };

const clock = (d: Date) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(d);
const names = (r: Row[]) => r.slice(0, 5).map((x) => x.name).join(", ") + (r.length > 5 ? ` and ${r.length - 5} more` : "");
const many = (n: number) => `${n} ${n === 1 ? "camera" : "cameras"}`;
export const lasted = (min: number) => (min < 60 ? `${Math.max(1, Math.round(min))} min` : `${Math.floor(min / 60)} h ${Math.round(min % 60)} min`);

export async function watchOutages(db: Db, appOrigin: string, log: { warn: (o: object, m?: string) => void }, now = new Date()): Promise<{ stopped: number; reminded: number; back: number }> {
  const out = { stopped: 0, reminded: 0, back: 0 };
  const tenants = (await db.tx(SYSTEM_CONTEXT, (c) => c.query(`
    SELECT t.id, p.features, coalesce(s.is_active, true) AS is_active, coalesce(s.after_min, 5) AS after_min
    FROM tenants t JOIN current_subscriptions sub ON sub.tenant_id = t.id AND sub.effective_status IN ('active', 'trialing', 'past_due')
    JOIN subscription_plans p ON p.id = sub.plan_id LEFT JOIN outage_settings s ON s.tenant_id = t.id
    WHERE t.status = 'active' AND t.deleted_at IS NULL AND EXISTS (SELECT 1 FROM cameras cam WHERE cam.tenant_id = t.id AND cam.deleted_at IS NULL)`))).rows;
  for (const t of tenants) {
    try {
      await db.tx({ tenantId: t.id, userId: null, isPlatformAdmin: false }, async (c) => {
        // One worker at a time per company.
        if (!(await c.query("SELECT pg_try_advisory_xact_lock(hashtextextended('outages:' || $1, 0)) AS got", [t.id])).rows[0].got) return;
        const cams = (await c.query(`
          SELECT cam.id, cam.status, cam.last_connected_at, cam.ai_enabled, cam.ai_last_seen_at, o.id AS outage, o.back_at, cam.deleted_at,
            (SELECT array_agg(DISTINCT r.detection_type) FROM ai_rules r WHERE r.camera_id = cam.id AND r.is_enabled AND r.deleted_at IS NULL) AS types
          FROM cameras cam LEFT JOIN camera_outages o ON o.camera_id = cam.id AND o.ended_at IS NULL WHERE cam.deleted_at IS NULL OR o.id IS NOT NULL`)).rows;
        const allowed = allowedRuleTypes(t.features) as string[];
        for (const cam of cams) {
          // Cameras that never worked are still being set up: nothing "stopped".
          const video = !cam.deleted_at && DOWN.includes(cam.status) && !!cam.last_connected_at;
          const aiSilent = !cam.deleted_at && cam.status === "online" && cam.ai_enabled && !!cam.ai_last_seen_at && (cam.types ?? []).some((x: string) => allowed.includes(x))
            && now.getTime() - new Date(cam.ai_last_seen_at).getTime() > AI_SILENT_MIN * 60_000;
          if (video || aiSilent) {
            if (cam.outage) { if (cam.back_at) await c.query("UPDATE camera_outages SET back_at = NULL WHERE id = $1", [cam.outage]); continue; }
            await c.query("INSERT INTO camera_outages (tenant_id, camera_id, kind, started_at) VALUES ($1, $2, $3, $4)", [t.id, cam.id, video ? "video" : "ai", video ? cam.last_connected_at : cam.ai_last_seen_at]);
          } else if (cam.outage && !cam.back_at) await c.query("UPDATE camera_outages SET back_at = $2 WHERE id = $1", [cam.outage, now]);
        }

        const pick = (where: string, args: unknown[]) => c.query(`
          SELECT o.id, o.camera_id, cam.name, b.id AS branch_id, b.name AS branch, o.kind, o.started_at
          FROM camera_outages o JOIN cameras cam ON cam.id = o.camera_id JOIN branches b ON b.id = cam.branch_id WHERE o.ended_at IS NULL AND ${where} ORDER BY cam.name`, args).then((r) => r.rows as Row[]);
        const say = (rows: Row[], template: string, text: (r: Row[], total: number) => { subject: string; body: string }) => tell(c, t.id, rows, template, text, emailAlertsAllowed(t.features), appOrigin, now);

        // Steady again: end the outage, and say so if people had been told.
        const ended = await pick(`o.back_at IS NOT NULL AND o.back_at <= $1::timestamptz - make_interval(mins => ${STEADY_MIN})`, [now]);
        if (ended.length) {
          const told = (await c.query("UPDATE camera_outages SET ended_at = back_at WHERE id = ANY($1) RETURNING id, told_at, back_at", [ended.map((r) => r.id)])).rows;
          const good = ended.filter((r) => told.some((x) => x.id === r.id && x.told_at));
          if (t.is_active) out.back += await say(good, "camera.back", (r, total) => ({
            subject: r.length === total ? `All cameras work again: ${r[0]!.branch}` : `${many(r.length)} working again: ${r[0]!.branch}`,
            body: `${names(r)}. Nothing was checked for about ${lasted((new Date(told.find((x) => x.id === r[0]!.id)!.back_at).getTime() - Math.min(...r.map((x) => x.started_at.getTime()))) / 60_000)}.`,
          }));
        }
        if (!t.is_active) return;

        const fresh = await pick("o.told_at IS NULL AND o.back_at IS NULL AND o.started_at <= $1::timestamptz - make_interval(mins => $2)", [now, t.after_min]);
        if (fresh.length) {
          await c.query("UPDATE camera_outages SET told_at = $2 WHERE id = ANY($1)", [fresh.map((r) => r.id), now]);
          for (const kind of ["video", "ai"] as const) out.stopped += await say(fresh.filter((r) => r.kind === kind), "camera.stopped", (r, total) => stopped(kind, r, total));
        }
        const late = await pick(`o.told_at <= $1::timestamptz - make_interval(mins => ${REMIND_MIN}) AND o.reminded_at IS NULL AND o.back_at IS NULL`, [now]);
        if (late.length) {
          await c.query("UPDATE camera_outages SET reminded_at = $2 WHERE id = ANY($1)", [late.map((r) => r.id), now]);
          out.reminded += await say(late, "camera.still_stopped", (r) => ({ subject: `Still not working: ${many(r.length)} at ${r[0]!.branch}`,
            body: `${names(r)}. Stopped since ${clock(new Date(Math.min(...r.map((x) => x.started_at.getTime()))))}. Lensmon cannot see or check anything there.` }));
        }
      });
    } catch (err) { log.warn({ tenantId: t.id, err: (err as Error).message }, "outage check failed"); } // the next minute tries again
  }
  return out;
}

function stopped(kind: "video" | "ai", r: Row[], total: number) {
  const since = clock(new Date(Math.min(...r.map((x) => x.started_at.getTime()))));
  if (kind === "ai") return { subject: `AI stopped checking ${many(r.length)}: ${r[0]!.branch}`, body: `${names(r)}. The cameras work, but AI has not checked them since ${since}. Contact Lensmon support if this does not clear.` };
  const all = r.length === total && total > 1;
  return { subject: all ? `All ${total} cameras stopped: ${r[0]!.branch}` : `${many(r.length)} stopped: ${r[0]!.branch}`,
    body: all ? `No video since ${since}. Check that the Lensmon PC is on and awake, then the internet and the recorder.` : `${names(r)}. No video since ${since}. Check the camera's power and cable.` };
}

/** One message per location and person, counting only cameras that person may see. Returns how many locations were reported. */
async function tell(c: pg.PoolClient, tenantId: string, rows: Row[], template: string, text: (r: Row[], total: number) => { subject: string; body: string }, email: boolean, appOrigin: string, now: Date) {
  const branches = new Map<string, Row[]>();
  for (const r of rows) branches.set(r.branch_id, [...(branches.get(r.branch_id) ?? []), r]);
  for (const [branchId, list] of branches) {
    const people = (await c.query(`
      SELECT u.id, u.email, u.alert_email_min_priority, array_agg(cam.id) AS sees FROM tenant_users u JOIN cameras cam ON cam.branch_id = $1 AND cam.deleted_at IS NULL
      WHERE u.status = 'active' AND u.deleted_at IS NULL AND (u.role = 'client_admin' OR (u.role = 'client_viewer' AND u.extra_permissions ? 'cameras.manage')
        OR EXISTS (SELECT 1 FROM user_visible_cameras g WHERE g.user_id = u.id AND g.camera_id = cam.id))
      GROUP BY u.id`, [branchId])).rows as { id: string; email: string; alert_email_min_priority: string; sees: string[] }[];
    for (const u of people) {
      const mine = list.filter((r) => u.sees.includes(r.camera_id));
      if (!mine.length) continue;
      const m = text(mine, u.sees.length), key = `outage:${template}:${mine[0]!.id}:${now.getTime()}`;
      await c.query(`INSERT INTO notifications (tenant_id, user_id, channel, template, subject, body, status, sent_at, dedup_key)
        VALUES ($1, $2, 'in_app', $3, $4, $5, 'sent', now(), $6) ON CONFLICT DO NOTHING`, [tenantId, u.id, template, m.subject.slice(0, 200), m.body.slice(0, 500), `${key}:in_app:${u.id}`]);
      if (email && u.alert_email_min_priority !== "none") {
        await c.query(`INSERT INTO notifications (tenant_id, user_id, channel, template, recipient, subject, body, status, next_retry_at, dedup_key)
          VALUES ($1, $2, 'email', $3, $4, $5, $6, 'pending', now(), $7) ON CONFLICT DO NOTHING`,
        [tenantId, u.id, template, u.email, `[Lensmon AI] ${m.subject}`.slice(0, 250), `${m.body}\n\nCamera health: ${appOrigin}/app/health`, `${key}:email:${u.id}`]);
      }
    }
  }
  return branches.size;
}
