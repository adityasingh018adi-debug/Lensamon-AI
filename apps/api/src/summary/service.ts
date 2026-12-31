/** Morning summary: what happened on one India day, limited to what the reader may see. */
import type pg from "pg";
import { tenantAiPlan } from "../ai/plan.js";
import { complianceOf, hygieneDay, notifyInApp } from "../hygiene/service.js";
import { visibleTask } from "../tasks/service.js";

/** viewer: null = sees every location, otherwise the person's id. */
export async function buildSummary(c: pg.PoolClient, day: string, viewer: string | null, now = new Date()) {
  const cam = (col: string, p: string) => `(${p}::uuid IS NULL OR ${col} IN (SELECT camera_id FROM user_visible_cameras WHERE user_id = ${p}))`;
  const inDay = (col: string) => `${col} >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND ${col} < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`;
  const alerts = (await c.query(`
    SELECT count(*) FILTER (WHERE ${inDay("al.created_at")})::int AS total,
           count(*) FILTER (WHERE ${inDay("al.created_at")} AND al.priority IN ('critical', 'high'))::int AS important,
           count(*) FILTER (WHERE ${inDay("al.created_at")} AND al.status IN ('open', 'notified'))::int AS unanswered,
           count(*) FILTER (WHERE al.status IN ('open', 'notified'))::int AS open_now
    FROM alerts al WHERE ${cam("al.camera_id", "$2")}`, [day, viewer])).rows[0] as { total: number; important: number; unanswered: number; open_now: number };
  const topCameras = (await c.query(`
    SELECT cam.id, cam.name, b.name AS branch, count(*)::int AS alerts FROM alerts al JOIN cameras cam ON cam.id = al.camera_id JOIN branches b ON b.id = cam.branch_id
    WHERE ${inDay("al.created_at")} AND ${cam("al.camera_id", "$2")} GROUP BY cam.id, b.name ORDER BY alerts DESC, cam.name LIMIT 5`, [day, viewer])).rows as { id: string; name: string; branch: string; alerts: number }[];
  const cameras = (await c.query(`
    SELECT cam.id, cam.name, b.name AS branch, cam.status FROM cameras cam JOIN branches b ON b.id = cam.branch_id
    WHERE ${cam("cam.id", "$1")} ORDER BY b.name, cam.name`, [viewer])).rows as { id: string; name: string; branch: string; status: string }[];
  const tasks = (await c.query(`
    SELECT count(*) FILTER (WHERE t.status = 'open')::int AS open, count(*) FILTER (WHERE t.status = 'open' AND t.due_at < $3)::int AS late,
           count(*) FILTER (WHERE t.status = 'done')::int AS to_check, count(*) FILTER (WHERE t.status = 'approved' AND ${inDay("t.closed_at")})::int AS fixed
    FROM tasks t WHERE ${visibleTask("$2")}`, [day, viewer, now])).rows[0] as { open: number; late: number; to_check: number; fixed: number };
  const h = await hygieneDay(c, { day, branchId: null, viewerUserId: viewer }, now), r = complianceOf([{ day, data: h }]);
  const s = h.summary;
  const checks = {
    score: r.score, passed: r.passed, failed: r.failed, branches: r.branches.map(({ name, score, failed }) => ({ name, score, failed })),
    problems: s.checklist.problem + s.temperatures.breach + s.photos.problem, missed: s.checklist.missed + s.temperatures.missed, unreviewedPhotos: s.photos.unreviewed,
    list: [
      ...h.temperatures.filter((x) => x.status === "breach").map((x) => ({ branch: x.branch as string, text: `${x.name}: ${x.value_c} °C, outside the limit` })),
      ...h.checklist.filter((x) => x.status === "problem").map((x) => ({ branch: x.branch as string, text: `${x.title}: problem` })),
      ...h.photos.filter((x) => x.review === "problem").map((x) => ({ branch: x.branch as string, text: `${x.camera}: problem in photo` })),
      ...h.checklist.filter((x) => x.status === "missed").map((x) => ({ branch: x.branch as string, text: `${x.title}: not done` })),
      ...h.temperatures.filter((x) => x.status === "missed").map((x) => ({ branch: x.branch as string, text: `${x.name} ${x.slot}: not recorded` })),
    ],
  };
  return { day, alerts, topCameras, cameras: { total: cameras.length, offline: cameras.filter((x) => ["offline", "auth_failed", "error"].includes(x.status)) }, tasks, checks };
}
export type Summary = Awaited<ReturnType<typeof buildSummary>>;

/** Nothing set up yet: a page of zeros helps nobody. */
export const isEmpty = (s: Summary) => !s.cameras.total && !s.checks.passed && !s.checks.failed && !s.checks.unreviewedPhotos && !s.tasks.open && !s.tasks.to_check && !s.tasks.fixed;

const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;
export const dayLabel = (day: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${day}T00:00:00Z`));

/** The short phone message and the longer email. Only counted facts; no score when nothing was checked. */
export function summaryText(s: Summary, appOrigin: string) {
  const { alerts: a, checks: k, tasks: t, cameras: c } = s;
  const attention = k.problems + k.missed + a.unanswered + t.late + c.offline.length;
  const subject = attention ? `Morning summary: ${n(attention, "thing needs", "things need")} attention` : "Morning summary: all good";
  const short = [
    k.score !== null && `Checks ${k.score}%`, k.problems && n(k.problems, "problem"), k.missed && `${k.missed} missed`,
    `${n(a.total, "alert")}${a.unanswered ? ` (${a.unanswered} unanswered)` : ""}`, t.late && n(t.late, "late task"), c.offline.length && `${n(c.offline.length, "camera")} offline`,
  ].filter(Boolean).join(", ") + ".";
  const more = (list: string[], max: number) => [...list.slice(0, max).map((x) => `  - ${x}`), ...(list.length > max ? [`  - and ${list.length - max} more`] : [])];
  const email = [
    `Summary of ${dayLabel(s.day)}`, "",
    "Food safety checks", k.score === null ? "  Nothing was checked." : `  ${k.score}% passed (${k.passed} of ${k.passed + k.failed}).`,
    ...more(k.list.map((x) => `${x.text} (${x.branch})`), 10), ...(k.unreviewedPhotos ? [`  ${n(k.unreviewedPhotos, "photo")} not looked at yet.`] : []), "",
    "Camera alerts", `  ${n(a.total, "alert")}, ${a.important} high or critical, ${a.unanswered} still unanswered.`, ...more(s.topCameras.map((x) => `${x.name} (${x.branch}): ${x.alerts}`), 3), "",
    "Fix-it tasks", `  ${t.fixed} fixed, ${t.open} to do, ${t.late} late, ${t.to_check} to check.`, "",
    "Cameras right now", c.offline.length ? `  ${c.offline.length} of ${c.total} offline:` : `  None of ${n(c.total, "camera")} reported offline.`, ...more(c.offline.map((x) => `${x.name} (${x.branch})`), 10), "",
    `Open the summary: ${appOrigin}/app/summary?day=${s.day}`, `Change the time or turn it off: ${appOrigin}/app/settings#morning-summary`,
  ].join("\n");
  return { subject, short, email };
}

export type Reader = { id: string; email: string; sees_all: boolean; summary_email: boolean };
/** In the app (and so on the phone), and by email when the plan has it. Once per person per key. */
export async function sendSummary(c: pg.PoolClient, tenantId: string, u: Reader, day: string, key: string, appOrigin: string, now = new Date()): Promise<boolean> {
  const s = await buildSummary(c, day, u.sees_all ? null : u.id, now);
  if (isEmpty(s)) return false;
  const text = summaryText(s, appOrigin);
  if (!(await notifyInApp(c, tenantId, u.id, "summary.morning", text.subject, text.short, key))) return false;
  if (u.summary_email && (await tenantAiPlan(c)).email) {
    await c.query(`INSERT INTO notifications (tenant_id, user_id, channel, template, recipient, subject, body, status, next_retry_at, dedup_key)
      VALUES ($1, $2, 'email', 'summary.morning', $3, $4, $5, 'pending', now(), $6) ON CONFLICT DO NOTHING`, [tenantId, u.id, u.email, `[Lensmon AI] ${text.subject}`, text.email, `${key}:email:${u.id}`]);
  }
  return true;
}
/** SQL: the person's time, with the default for their role. */
export const SUMMARY_AT = "coalesce(u.summary_at, CASE WHEN u.role = 'client_admin' THEN '08:00' ELSE 'off' END)";
export const SEES_ALL = "(u.role = 'client_admin' OR u.extra_permissions ? 'cameras.manage')";
