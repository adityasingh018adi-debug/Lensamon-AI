/**
 * Kitchen hygiene: what was expected on a day, what was done, and what was missed.
 * All judgements are made by people. Days and times are India time.
 */
import type pg from "pg";
import type { ObjectStore } from "../storage/objects.js";
import type { ReportDoc } from "../reports/export.js";

export const PROBLEMS = {
  no_hairnet: "No hairnet", no_mask: "No mask", no_gloves: "No gloves", no_apron: "No apron", dirty_area: "Dirty area", other: "Other",
} as const;
export const CATEGORIES = { opening: "Opening", cleaning: "Cleaning", closing: "Closing", pest_control: "Pest control", waste: "Waste", receiving: "Receiving and storage", food_safety: "Food safety", guest_areas: "Guest areas", rooms: "Rooms", safety: "Safety" } as const;
export const POINT_KINDS = { fridge: "Fridge", freezer: "Freezer", cold_room: "Cold room", cooking: "Cooking", hot_holding: "Hot holding", other: "Other" } as const;

/** Minutes after the planned time before something counts as late or missed. */
export const GRACE_MIN = 30;
const TZ = "Asia/Kolkata";
/** SQL for the moment of an India-time day + time. */
const moment = (day: string, time: string) => `((${day} + ${time}) AT TIME ZONE '${TZ}')`;

/** viewerUserId set: only branches (and photos of cameras) granted to that Viewer. */
export type Scope = { day: string; branchId: string | null; viewerUserId: string | null };
const branchFilter = (col: string) => `AND ($2::uuid IS NULL OR ${col} = $2)
  AND ($3::uuid IS NULL OR ${col} IN (SELECT vc.branch_id FROM cameras vc JOIN user_camera_grants vg ON vg.camera_id = vc.id AND vg.user_id = $3 WHERE vc.deleted_at IS NULL))`;

export async function hygieneDay(c: pg.PoolClient, s: Scope, now = new Date()) {
  const p = [s.day, s.branchId, s.viewerUserId];
  const late = `make_interval(mins => ${GRACE_MIN})`;
  const photos = (await c.query(`
    SELECT p.id, p.camera_id, cam.name AS camera, b.name AS branch, p.source, p.due_at, p.status, p.error, p.captured_at, p.stream,
           p.review, p.problems, p.note, p.reviewed_at, u.full_name AS reviewed_by,
           (p.media_key IS NOT NULL AND EXISTS (SELECT 1 FROM media_objects m WHERE m.key = p.media_key AND m.expires_at > now())) AS has_image
    FROM hygiene_photos p JOIN cameras cam ON cam.id = p.camera_id JOIN branches b ON b.id = cam.branch_id
    LEFT JOIN tenant_users u ON u.id = p.reviewed_by
    WHERE p.due_at >= ${moment("$1::date", "time '00:00'")} AND p.due_at < ${moment("($1::date + 1)", "time '00:00'")}
      AND ($2::uuid IS NULL OR cam.branch_id = $2)
      AND ($3::uuid IS NULL OR p.camera_id IN (SELECT camera_id FROM user_camera_grants WHERE user_id = $3))
    ORDER BY p.due_at DESC, cam.name`, p)).rows;

  const checklist = (await c.query(`
    SELECT i.id, b.name AS branch, i.branch_id, i.category, i.title, to_char(i.due_time, 'HH24:MI') AS due, i.photo_required,
           e.id AS entry_id, e.note, e.done_at, u.full_name AS done_by, e.media_key IS NOT NULL AS has_photo,
           e.done_at > d.due_at + ${late} AS late,
           coalesce(e.result, CASE WHEN $4::timestamptz > d.due_at + ${late} THEN 'missed' ELSE 'pending' END) AS status
    FROM hygiene_checklist_items i
    CROSS JOIN LATERAL (SELECT ${moment("$1::date", "i.due_time")} AS due_at) d
    JOIN branches b ON b.id = i.branch_id
    LEFT JOIN hygiene_checklist_entries e ON e.item_id = i.id AND e.day = $1::date
    LEFT JOIN tenant_users u ON u.id = e.done_by
    WHERE (e.id IS NOT NULL OR (extract(isodow FROM $1::date) = ANY (i.days) AND i.created_at <= d.due_at AND (i.deleted_at IS NULL OR i.deleted_at >= d.due_at)))
      ${branchFilter("i.branch_id")}
    ORDER BY b.name, i.due_time, i.title`, [...p, now])).rows;

  const temperatures = (await c.query(`
    SELECT t.id AS point_id, t.name, t.kind, b.name AS branch, t.branch_id, to_char(sl.slot, 'HH24:MI') AS slot,
           coalesce(l.min_c, t.min_c) AS min_c, coalesce(l.max_c, t.max_c) AS max_c,
           l.value_c, l.is_breach, l.note, l.recorded_at, u.full_name AS recorded_by, l.recorded_at > d.due_at + ${late} AS late,
           CASE WHEN l.id IS NOT NULL THEN CASE WHEN l.is_breach THEN 'breach' ELSE 'ok' END
                WHEN $4::timestamptz > d.due_at + ${late} THEN 'missed' ELSE 'pending' END AS status
    FROM hygiene_temperature_points t
    CROSS JOIN LATERAL unnest(t.times) AS sl(slot)
    CROSS JOIN LATERAL (SELECT ${moment("$1::date", "sl.slot")} AS due_at) d
    JOIN branches b ON b.id = t.branch_id
    LEFT JOIN hygiene_temperature_logs l ON l.point_id = t.id AND l.day = $1::date AND l.slot = sl.slot
    LEFT JOIN tenant_users u ON u.id = l.recorded_by
    WHERE (l.id IS NOT NULL OR (t.created_at <= d.due_at AND (t.deleted_at IS NULL OR t.deleted_at >= d.due_at)))
      ${branchFilter("t.branch_id")}
    UNION ALL
    SELECT t.id, t.name, t.kind, b.name, t.branch_id, NULL, l.min_c, l.max_c, l.value_c, l.is_breach, l.note, l.recorded_at, u.full_name, false,
           CASE WHEN l.is_breach THEN 'breach' ELSE 'ok' END
    FROM hygiene_temperature_logs l JOIN hygiene_temperature_points t ON t.id = l.point_id JOIN branches b ON b.id = t.branch_id
    LEFT JOIN tenant_users u ON u.id = l.recorded_by
    WHERE l.day = $1::date AND l.slot IS NULL ${branchFilter("t.branch_id")}
    ORDER BY 4, 2, 6 NULLS LAST, 12`, [...p, now])).rows;

  const n = (rows: { status: string }[], st: string) => rows.filter((r) => r.status === st).length;
  return {
    photos, checklist, temperatures,
    summary: {
      photos: {
        taken: n(photos, "captured"), failed: n(photos, "failed"), pending: n(photos, "pending"),
        ok: photos.filter((x) => x.review === "ok").length, problem: photos.filter((x) => x.review === "problem").length,
        unreviewed: photos.filter((x) => x.status === "captured" && !x.review).length,
      },
      checklist: { total: checklist.length, done: n(checklist, "done"), problem: n(checklist, "problem"), missed: n(checklist, "missed"), pending: n(checklist, "pending") },
      temperatures: { readings: n(temperatures, "ok") + n(temperatures, "breach"), breach: n(temperatures, "breach"), missed: n(temperatures, "missed"), pending: n(temperatures, "pending") },
    },
  };
}
export type HygieneDay = Awaited<ReturnType<typeof hygieneDay>>;

export type Tally = { passed: number; failed: number };
const tally = (): Tally => ({ passed: 0, failed: 0 });
/** Share of passed checks, or null when there was nothing to check: never a made-up 100%. */
export const score = (t: Tally): number | null => (t.passed + t.failed ? Math.round((1000 * t.passed) / (t.passed + t.failed)) / 10 : null);

/** A shift runs from its start until the next shift starts; the last one runs past midnight until the first. */
export type Shift = { name: string; start: string };
export const DEFAULT_SHIFTS: Shift[] = [{ name: "Morning", start: "06:00" }, { name: "Evening", start: "14:00" }, { name: "Night", start: "22:00" }];
/** time is "HH:MM" in India time; shifts are sorted by start. */
export const shiftOf = (time: string, shifts: Shift[]): Shift => shifts.findLast((s) => s.start <= time) ?? shifts.at(-1)!;
export const loadShifts = async (c: pg.PoolClient, tenantId: string): Promise<Shift[]> =>
  (await c.query("SELECT shifts FROM hygiene_settings WHERE tenant_id = $1", [tenantId])).rows[0]?.shifts ?? DEFAULT_SHIFTS;
/** "06:00 to 14:00" for each shift. */
export const shiftHours = (shifts: Shift[]) => shifts.map((s, i) => ({ ...s, end: shifts[(i + 1) % shifts.length]!.start }));

/**
 * Compliance score. Only recorded or missed checks count, each with the same weight:
 *   passed: task done (also when late), temperature inside its limit, photo reviewed as OK
 *   failed: task marked as a problem or missed, temperature outside its limit or missed, photo reviewed as a problem
 * Not counted: checks not due yet, photos nobody has reviewed or that could not be taken, and AI alerts.
 * A check belongs to the shift of its planned time (extra temperature readings: the time they were taken).
 */
export function complianceOf(days: { day: string; data: Pick<HygieneDay, "photos" | "checklist" | "temperatures"> }[], shifts: Shift[] = DEFAULT_SHIFTS) {
  const perShift = () => new Map(shifts.map((s) => [s.name, tally()]));
  const byShift = perShift(), branchShift = new Map<string, Map<string, Tally>>();
  const shiftRows = (m: Map<string, Tally>) => shifts.map((s) => ({ name: s.name, ...m.get(s.name)!, score: score(m.get(s.name)!) }));
  const total = tally(), kinds = { checklist: tally(), temperatures: tally(), photos: tally() };
  const branches = new Map<string, Tally>(), failures = new Map<string, number>();
  const trend = days.map(({ day, data }) => {
    const t = tally();
    const add = (kind: keyof typeof kinds, branch: string, time: string, ok: boolean, what: string) => {
      if (!branches.has(branch)) { branches.set(branch, tally()); branchShift.set(branch, perShift()); }
      const shift = shiftOf(time, shifts).name;
      for (const x of [t, total, kinds[kind], branches.get(branch)!, byShift.get(shift)!, branchShift.get(branch)!.get(shift)!]) ok ? x.passed++ : x.failed++;
      if (!ok) failures.set(what, (failures.get(what) ?? 0) + 1);
    };
    for (const x of data.checklist) if (x.status !== "pending") add("checklist", x.branch, x.due, x.status === "done", x.title);
    for (const x of data.temperatures) if (x.status !== "pending") add("temperatures", x.branch, x.slot ?? istTime(x.recorded_at), x.status === "ok", `${x.name} temperature`);
    for (const x of data.photos) if (x.review) add("photos", x.branch, istTime(x.due_at), x.review === "ok", `${x.camera} photo`);
    return { day, score: score(t), ...t };
  });
  return {
    ...total, score: score(total), trend,
    kinds: Object.entries(kinds).map(([kind, t]) => ({ kind, ...t, score: score(t) })),
    shifts: shiftRows(byShift),
    branches: [...branches].map(([name, t]) => ({ name, ...t, score: score(t), shifts: shiftRows(branchShift.get(name)!) })).sort((x, y) => (x.score ?? 0) - (y.score ?? 0)),
    topFailures: [...failures].map(([name, count]) => ({ name, count })).sort((x, y) => y.count - x.count).slice(0, 8),
  };
}

/** Reads a stored photo. The caller has already checked access to the record that owns the key. */
export async function readPhoto(c: pg.PoolClient, key: string | null, store: ObjectStore | null): Promise<Buffer | null> {
  if (!key) return null;
  const m = (await c.query("SELECT data, storage, object_key FROM media_objects WHERE key = $1 AND expires_at > now()", [key])).rows[0];
  if (!m) return null;
  return m.storage === "s3" ? (store ? store.get(m.object_key) : null) : m.data;
}

export const DEFAULT_PHOTO_DAYS = 1;
/** Days this company keeps hygiene photos. Call inside the tenant's own context. */
export const photoDays = async (c: pg.PoolClient, tenantId: string): Promise<number> =>
  (await c.query("SELECT photo_days FROM hygiene_settings WHERE tenant_id = $1", [tenantId])).rows[0]?.photo_days ?? DEFAULT_PHOTO_DAYS;

const REPORT_PHOTOS = 12;
/** Photos for the PDF: problems first, then the rest, newest first. */
export async function reportPhotos(c: pg.PoolClient, d: HygieneDay, store: ObjectStore | null) {
  const pick = d.photos.filter((p) => p.has_image)
    .sort((a, b) => Number(b.review === "problem") - Number(a.review === "problem")).slice(0, REPORT_PHOTOS);
  const keys = new Map((await c.query("SELECT id, media_key FROM hygiene_photos WHERE id = ANY($1::uuid[])", [pick.map((p) => p.id)])).rows.map((r) => [r.id, r.media_key]));
  const images: { jpeg: Buffer; caption: string }[] = [];
  for (const p of pick) {
    const jpeg = await readPhoto(c, keys.get(p.id) ?? null, store).catch(() => null);
    if (jpeg) images.push({ jpeg, caption: `${p.camera} ${istTime(p.captured_at)}: ${reviewText(p)}` });
  }
  return images;
}

const istTime = (v: unknown) => (v ? new Date(new Date(v as string).getTime() + 5.5 * 3600_000).toISOString().slice(11, 16) : "");
const reviewText = (p: { status: string; review: string | null; problems: string[] }) =>
  p.review === "ok" ? "OK" : p.review === "problem" ? `Problem: ${p.problems.map((x) => PROBLEMS[x as keyof typeof PROBLEMS]).join(", ")}`
    : p.status === "captured" ? "Not checked yet" : p.status === "failed" ? "Photo not taken" : "Waiting";
const STATUS = { done: "Done", problem: "Problem", missed: "Missed", pending: "Not done yet", ok: "OK", breach: "Outside limit" } as Record<string, string>;
export const limitText = (min: number | null, max: number | null) =>
  min !== null && max !== null ? `${min} to ${max} °C` : max !== null ? `${max} °C or below` : `${min} °C or above`;

export function hygieneDoc(tenant: string, d: HygieneDay, dayLabel: string, scope: string, now: Date, images: { jpeg: Buffer; caption: string }[]): ReportDoc {
  const { photos: p, checklist: k, temperatures: t } = d.summary;
  return {
    title: "Kitchen hygiene report", subtitle: `${tenant} · ${dayLabel}`,
    meta: [
      ["Scope", scope],
      ["Checklist", `${k.done} of ${k.total} done · ${k.problem} problem · ${k.missed} missed${k.pending ? ` · ${k.pending} not done yet` : ""}`],
      ["Temperatures", `${t.readings} readings · ${t.breach} outside limit · ${t.missed} missed${t.pending ? ` · ${t.pending} not done yet` : ""}`],
      ["Photo checks", `${p.taken} taken · ${p.ok} OK · ${p.problem} problem · ${p.unreviewed} not checked · ${p.failed} not taken`],
      ["Generated", `${now.toISOString().slice(0, 10)} ${istTime(now)} (India time)`],
    ],
    sections: [
      { title: "Checklist", columns: [
        { key: "due", label: "Due", width: 7 }, { key: "branch", label: "Branch", width: 14 }, { key: "category", label: "Type", width: 11 }, { key: "title", label: "Task", width: 34 },
        { key: "status", label: "Result", width: 11 }, { key: "at", label: "Time", width: 10 }, { key: "done_by", label: "By", width: 15 }, { key: "note", label: "Note", width: 28 }],
        rows: d.checklist.map((x) => ({ ...x, category: CATEGORIES[x.category as keyof typeof CATEGORIES], status: STATUS[x.status], at: `${istTime(x.done_at)}${x.late ? " (late)" : ""}` })) },
      { title: "Temperatures", columns: [
        { key: "slot", label: "Due", width: 7 }, { key: "branch", label: "Branch", width: 14 }, { key: "name", label: "Where", width: 20 }, { key: "value_c", label: "Reading °C", kind: "num1", width: 10 },
        { key: "limit", label: "Limit", width: 14 }, { key: "status", label: "Result", width: 12 }, { key: "at", label: "Time", width: 10 }, { key: "recorded_by", label: "By", width: 15 }, { key: "note", label: "Action taken", width: 26 }],
        rows: d.temperatures.map((x) => ({ ...x, slot: x.slot ?? "Extra", limit: limitText(x.min_c, x.max_c), status: STATUS[x.status], at: `${istTime(x.recorded_at)}${x.late ? " (late)" : ""}` })) },
      { title: "Photo checks", columns: [
        { key: "due", label: "Due", width: 7 }, { key: "branch", label: "Branch", width: 14 }, { key: "camera", label: "Camera", width: 18 }, { key: "taken", label: "Taken", width: 7 },
        { key: "result", label: "Result", width: 30 }, { key: "reviewed_by", label: "Checked by", width: 15 }, { key: "note", label: "Note", width: 28 }],
        rows: d.photos.map((x) => ({ ...x, due: x.source === "manual" ? "Extra" : istTime(x.due_at), taken: istTime(x.captured_at), result: reviewText(x), note: x.note ?? x.error })),
        note: "Results are marked by a person looking at each photo. They are not made by AI. Long notes are cut in the PDF; the Excel file has them in full. Photos are included only while they are stored." },
    ],
    images,
  };
}

const pct = (s: number | null) => (s === null ? "No checks" : `${s}%`);
/** One period (a week or a month) as a printable report. */
export function complianceDoc(tenant: string, r: ReturnType<typeof complianceOf>, o: { period: string; scope: string; previous: string; previousScore: number | null; shifts: Shift[]; now: Date }): ReportDoc {
  const cols = (label: string, width = 34) => [{ key: "name", label, width }, { key: "passed", label: "Passed", kind: "int" as const, width: 12 }, { key: "failed", label: "Failed or missed", kind: "int" as const, width: 16 }, { key: "result", label: "Score", width: 14 }];
  const rows = <T extends { score: number | null }>(l: T[]) => l.map((x) => ({ ...x, result: pct(x.score) }));
  const kind = { checklist: "Checklist tasks", temperatures: "Temperatures", photos: "Reviewed photos" };
  return {
    title: "Hygiene compliance report", subtitle: `${tenant} · ${o.period}`,
    meta: [["Scope", o.scope], ["Score", `${pct(r.score)}${r.score === null ? "" : ` (${r.passed} of ${r.passed + r.failed} checks passed)`}`], [`Before (${o.previous})`, pct(o.previousScore)],
      ["How it is calculated", "Passed checks divided by passed plus failed or missed checks. Each check counts the same."],
      ["Please note", "An internal score from your own records. It is not an official food-safety certificate."],
      ["Generated", `${new Date(o.now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10)} ${istTime(o.now)} (India time)`]],
    sections: [
      { title: "By location and shift", columns: [{ key: "name", label: "Location", width: 28 }, ...o.shifts.map((s, i) => ({ key: `s${i}`, label: s.name, width: 14 })), { key: "result", label: "All shifts", width: 14 }],
        rows: rows(r.branches).map((b) => ({ ...b, ...Object.fromEntries(b.shifts.map((s, i) => [`s${i}`, pct(s.score)])) })),
        note: `Shifts: ${shiftHours(o.shifts).map((s) => `${s.name} ${s.start} to ${s.end}`).join(", ")}. A check belongs to the shift of its planned time.` },
      { title: "By shift", columns: cols("Shift"), rows: rows(r.shifts) },
      { title: "By type of check", columns: cols("Type"), rows: rows(r.kinds).map((x) => ({ ...x, name: kind[x.kind as keyof typeof kind] })) },
      { title: "Failed most often", columns: [{ key: "name", label: "Check", width: 60 }, { key: "count", label: "Times", kind: "int", width: 12 }], rows: r.topFailures },
      { title: "By day", columns: cols("Day"), rows: rows(r.trend).map((x) => ({ ...x, name: x.day })) },
    ],
  };
}

/** Admins, plus Viewers who record hygiene checks and can see a camera in the branch. */
export async function hygieneRecipients(c: pg.PoolClient, tenantId: string, branchId: string) {
  return (await c.query(`
    SELECT u.id, u.email, u.role, u.alert_email_min_priority FROM tenant_users u
    WHERE u.tenant_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL
      AND (u.role = 'client_admin' OR (u.extra_permissions ? 'hygiene.record' AND EXISTS (
        SELECT 1 FROM user_camera_grants g JOIN cameras cam ON cam.id = g.camera_id WHERE g.user_id = u.id AND cam.branch_id = $2 AND cam.deleted_at IS NULL)))`,
    [tenantId, branchId])).rows as { id: string; email: string; role: string; alert_email_min_priority: string }[];
}

export async function notifyInApp(c: pg.PoolClient, tenantId: string, userId: string, template: string, subject: string, body: string, dedup: string) {
  return (await c.query(
    `INSERT INTO notifications (tenant_id, user_id, channel, template, subject, body, status, sent_at, dedup_key)
     VALUES ($1, $2, 'in_app', $3, $4, $5, 'sent', now(), $6) ON CONFLICT DO NOTHING`,
    [tenantId, userId, template, subject.slice(0, 200), body, `${dedup}:in_app:${userId}`])).rowCount ?? 0;
}

/** A common starting set. Limits are widely used defaults; each kitchen must check them against its own food-safety plan. */
export const STARTER_ITEMS: { category: keyof typeof CATEGORIES; title: string; due: string; days?: number[] }[] = [
  { category: "opening", title: "Staff in clean uniform, hairnet and mask before entering", due: "09:00" },
  { category: "opening", title: "Handwash sinks have soap, water and paper towels", due: "09:00" },
  { category: "opening", title: "Work tables and equipment clean before use", due: "09:15" },
  { category: "pest_control", title: "Checked for signs of pests; traps in place", due: "10:00", days: [1] },
  { category: "opening", title: "Kitchen clean and ready to open", due: "12:30" },
  { category: "cleaning", title: "Cutting boards and knives washed and sanitised", due: "17:30" },
  { category: "cleaning", title: "Floors and drains cleaned", due: "17:45" },
  { category: "waste", title: "Waste bins emptied and covered", due: "18:00" },
  { category: "waste", title: "Waste bins emptied at night", due: "22:15" },
  { category: "closing", title: "Food covered, labelled and stored", due: "22:15" },
  { category: "closing", title: "Gas and equipment off, doors locked", due: "23:00" },
];
export const STARTER_POINTS: { name: string; kind: keyof typeof POINT_KINDS; min?: number; max?: number; times: string[] }[] = [
  { name: "Main fridge", kind: "fridge", max: 5, times: ["09:00", "13:00", "18:00", "22:00"] },
  { name: "Main freezer", kind: "freezer", max: -18, times: ["09:00", "13:00", "18:00", "22:00"] },
  { name: "Cooked food (centre)", kind: "cooking", min: 75, times: [] },
  { name: "Hot holding", kind: "hot_holding", min: 65, times: ["13:30", "17:00", "20:30"] },
];
type Pack = { label: string; description: string; items: typeof STARTER_ITEMS; points: typeof STARTER_POINTS };
/** Extra lists that can be added to a branch at any time. Common good practice, not a legal checklist: the owner adapts them. */
export const PACKS: Record<"kitchen_more" | "hotel", Pack> = {
  kitchen_more: { label: "More kitchen food safety", description: "Receiving goods, storage, allergens, oil, staff health and safety.",
    items: [
      { category: "receiving", title: "Deliveries checked: temperature, expiry dates and packaging", due: "11:00" },
      { category: "receiving", title: "Older stock moved to the front (first in, first out)", due: "11:15" },
      { category: "receiving", title: "Expired and damaged food removed and recorded", due: "11:30" },
      { category: "food_safety", title: "Staff fit for work: no fever, vomiting or open cuts", due: "09:10" },
      { category: "food_safety", title: "Raw and cooked food stored and prepared separately", due: "10:30" },
      { category: "food_safety", title: "Vegetables and fruit washed and sanitised", due: "10:45" },
      { category: "food_safety", title: "Allergen list up to date for today's menu", due: "12:30" },
      { category: "food_safety", title: "Frying oil checked and changed if needed", due: "16:00" },
      { category: "food_safety", title: "Prepared food labelled with date and time", due: "17:00" },
      { category: "safety", title: "Fire extinguishers in place, exits clear", due: "09:30" },
      { category: "safety", title: "First-aid box complete", due: "10:00", days: [1] },
      { category: "cleaning", title: "Exhaust hood and filters cleaned", due: "17:00", days: [1] },
      { category: "cleaning", title: "Fridges and cold room cleaned inside", due: "16:30", days: [4] },
    ],
    points: [
      { name: "Chilled goods on delivery", kind: "other", max: 5, times: [] },
      { name: "Reheated food (centre)", kind: "cooking", min: 75, times: [] },
    ] },
  hotel: { label: "Hotel", description: "Lobby, rooms, restrooms, breakfast buffet, pool, linen and safety rounds.",
    items: [
      { category: "guest_areas", title: "Lobby, reception and lifts clean and tidy", due: "08:00" },
      { category: "guest_areas", title: "Public restrooms clean and stocked: morning round", due: "09:00" },
      { category: "guest_areas", title: "Public restrooms clean and stocked: afternoon round", due: "14:00" },
      { category: "guest_areas", title: "Public restrooms clean and stocked: evening round", due: "19:00" },
      { category: "guest_areas", title: "Breakfast buffet covered, labelled and allergen cards in place", due: "07:00" },
      { category: "guest_areas", title: "Pool water tested and result written in the note", due: "07:30" },
      { category: "guest_areas", title: "Pool rescue equipment in place, pool closed at night", due: "21:00" },
      { category: "rooms", title: "Checked-out rooms cleaned and inspected", due: "14:30" },
      { category: "rooms", title: "Occupied rooms serviced", due: "16:00" },
      { category: "rooms", title: "Clean linen stored covered, used linen kept apart", due: "16:30" },
      { category: "rooms", title: "Room repairs reported to maintenance", due: "17:00" },
      { category: "safety", title: "Fire exits and corridors clear: morning round", due: "09:30" },
      { category: "safety", title: "Fire exits and corridors clear: night round", due: "22:00" },
      { category: "safety", title: "Fire alarm panel shows no fault", due: "10:00" },
      { category: "safety", title: "Lost and found items recorded", due: "18:00" },
      { category: "pest_control", title: "Rooms and corridors checked for signs of pests", due: "11:00", days: [1] },
    ],
    points: [
      { name: "Breakfast buffet: hot food", kind: "hot_holding", min: 65, times: ["07:30", "09:30"] },
      { name: "Breakfast buffet: cold food", kind: "other", max: 5, times: ["07:30", "09:30"] },
    ] },
};

const EVERY_DAY_CHECKS = ["Person in a danger zone", "Dirty area or items left in the wrong place, compared with a clean photo", "Camera covered or moved"];
type Template = Pack & { /** Camera checks that exist today and suit this business; the owner sets them up per camera. */ cameraChecks: string[] };
/** One per type of business. A location starts from a template and the owner changes anything afterwards. Not a legal checklist. */
export const TEMPLATES: Record<"cafe" | "restaurant" | "hotel" | "central_kitchen", Template> = {
  cafe: { label: "Café", description: "Counter, coffee machine, display fridge and seating. Open 7 am to 10 pm.",
    items: [
      { category: "opening", title: "Staff in clean uniform, hair covered, hands washed", due: "07:00" },
      { category: "opening", title: "Handwash sink has soap, water and paper towels", due: "07:00" },
      { category: "opening", title: "Counter, tables and coffee machine clean before opening", due: "07:15" },
      { category: "food_safety", title: "Milk and cream in date and kept cold", due: "07:30" },
      { category: "food_safety", title: "Display food covered, labelled with date and time", due: "08:00" },
      { category: "food_safety", title: "Allergen list up to date for today's menu", due: "08:00" },
      { category: "receiving", title: "Deliveries checked: temperature, expiry dates and packaging", due: "10:00" },
      { category: "cleaning", title: "Steam wand, grinder and blender cleaned: midday", due: "13:00" },
      { category: "guest_areas", title: "Seating area and restroom clean: morning round", due: "11:00" },
      { category: "guest_areas", title: "Seating area and restroom clean: evening round", due: "18:00" },
      { category: "waste", title: "Waste bins emptied and covered", due: "16:00" },
      { category: "closing", title: "Coffee machine cleaned and flushed", due: "21:45" },
      { category: "closing", title: "Leftover food thrown away or labelled and stored", due: "22:00" },
      { category: "closing", title: "Equipment off, floor cleaned, doors locked", due: "22:15" },
      { category: "pest_control", title: "Checked for signs of pests; traps in place", due: "09:00", days: [1] },
      { category: "safety", title: "Fire extinguisher in place, exit clear", due: "09:00", days: [1] },
    ],
    points: [
      { name: "Milk fridge", kind: "fridge", max: 5, times: ["07:15", "13:00", "19:00"] },
      { name: "Display fridge", kind: "fridge", max: 5, times: ["07:15", "13:00", "19:00"] },
      { name: "Freezer", kind: "freezer", max: -18, times: ["07:15", "19:00"] },
      { name: "Reheated food (centre)", kind: "cooking", min: 75, times: [] },
    ], cameraChecks: ["Counter left without staff", "Long queue at the counter", ...EVERY_DAY_CHECKS.slice(1)] },
  restaurant: { label: "Restaurant", description: "Kitchen working 9 am to 11 pm, serving from 1 pm.", items: STARTER_ITEMS, points: STARTER_POINTS, cameraChecks: EVERY_DAY_CHECKS },
  hotel: { label: "Hotel", description: "The restaurant kitchen list, plus lobby, rooms, breakfast buffet, pool and safety rounds.",
    items: [...STARTER_ITEMS, ...PACKS.hotel.items], points: [...STARTER_POINTS, ...PACKS.hotel.points], cameraChecks: ["Reception left without staff", "Long queue at reception", ...EVERY_DAY_CHECKS] },
  central_kitchen: { label: "Central kitchen", description: "Receiving, batch cooking, cooling, packing and dispatch to outlets. Works 5 am to 9 pm.",
    items: [
      { category: "opening", title: "Staff in clean uniform, hairnet, mask and gloves before entering", due: "05:00" },
      { category: "opening", title: "Staff fit for work: no fever, vomiting or open cuts", due: "05:00" },
      { category: "opening", title: "Production lines and equipment clean before use", due: "05:15" },
      { category: "receiving", title: "Raw material checked: temperature, expiry dates and supplier batch", due: "06:30" },
      { category: "receiving", title: "Raw material labelled and stored, older stock first", due: "07:00" },
      { category: "food_safety", title: "Raw and cooked areas and tools kept apart", due: "06:00" },
      { category: "food_safety", title: "Batch sheet filled in: product, batch number, cooking time", due: "10:00" },
      { category: "food_safety", title: "Cooked food cooled quickly, start and end time written in the note", due: "11:00" },
      { category: "food_safety", title: "Packs labelled with product, batch, date and allergens", due: "12:00" },
      { category: "food_safety", title: "Retained food sample kept for each batch", due: "12:30" },
      { category: "food_safety", title: "Dispatch: vehicle clean, boxes closed, order checked: first run", due: "13:00" },
      { category: "food_safety", title: "Dispatch: vehicle clean, boxes closed, order checked: second run", due: "17:00" },
      { category: "cleaning", title: "Lines cleaned and sanitised between products", due: "14:00" },
      { category: "cleaning", title: "Floors and drains cleaned", due: "20:00" },
      { category: "cleaning", title: "Exhaust hood and filters cleaned", due: "19:00", days: [1] },
      { category: "waste", title: "Food waste removed from production area: midday", due: "13:30" },
      { category: "waste", title: "Food waste removed from production area: night", due: "20:30" },
      { category: "pest_control", title: "Checked for signs of pests; traps and door seals in place", due: "08:00", days: [1] },
      { category: "safety", title: "Fire extinguishers in place, exits clear", due: "05:30" },
      { category: "safety", title: "Machine guards in place", due: "05:30" },
      { category: "closing", title: "Gas and equipment off, cold rooms closed, doors locked", due: "21:00" },
    ],
    points: [
      { name: "Raw cold room", kind: "cold_room", max: 5, times: ["05:15", "11:00", "17:00", "21:00"] },
      { name: "Cooked food cold room", kind: "cold_room", max: 5, times: ["05:15", "11:00", "17:00", "21:00"] },
      { name: "Frozen store", kind: "freezer", max: -18, times: ["05:15", "11:00", "17:00", "21:00"] },
      { name: "Batch cooking (centre)", kind: "cooking", min: 75, times: [] },
      { name: "Chilled dispatch", kind: "other", max: 5, times: ["13:00", "17:00"] },
      { name: "Hot dispatch", kind: "hot_holding", min: 65, times: [] },
      { name: "Chilled goods on delivery", kind: "other", max: 5, times: [] },
    ], cameraChecks: ["Packing or dispatch desk left without staff", "Person too long in the cold room", ...EVERY_DAY_CHECKS] },
};

/** Suggested photo times: staff arrive at 9 am, the kitchen closes between 10 and 11 pm. */
export const STARTER_PHOTO_TIMES = ["09:30", "10:30", "11:30", "12:30", "13:30", "14:30", "16:00", "17:30", "19:00", "20:30", "21:30", "22:30"];
