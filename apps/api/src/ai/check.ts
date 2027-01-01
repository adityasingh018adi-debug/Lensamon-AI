/**
 * "AI check": one live picture from a camera, what the detector sees in it, and a plain reason why
 * this camera does or does not raise alerts right now. Nothing here is stored and no alert is created.
 */
import { VEHICLE_CLASSES } from "./rules.js";

export type Detection = { label: string; confidence: number; box: [number, number, number, number]; /** Live view only: clothing judged missing. */ missing?: string[] };
export type Detect = (jpeg: Buffer) => Promise<Detection[]>;

/** Calls the AI service's detector on one picture (private network). */
export const createDetect = (url: string | undefined, token: string | undefined): Detect | null => (!url || !token ? null : async (jpeg) => {
  const r = await fetch(`${url.replace(/\/$/, "")}/v1/detect`, { method: "POST", body: new Uint8Array(jpeg),
    headers: { authorization: `Bearer ${token}`, "content-type": "image/jpeg" }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`AI service answered ${r.status}`);
  return ((await r.json()) as { detections: Detection[] }).detections;
});

/** What the AI service saw in the newest frame of a camera; kept in its memory only. */
export type LiveZone = { ruleId: string; zoneId: string; holding: boolean; people?: number | null; state?: "no_photo" | "waiting" | "clear" | "changed" | "hidden" | "cannot_compare"; changed?: number; boxes?: Detection["box"][] };
export type LiveFrame = { ageSec: number; looksForPeople: boolean; zones: LiveZone[]; detections: Detection[] };
export type LiveBoxes = (cameraIds: string[]) => Promise<Record<string, LiveFrame>>;

export const createLiveBoxes = (url: string | undefined, token: string | undefined): LiveBoxes | null => (!url || !token ? null : async (ids) => {
  const r = await fetch(`${url.replace(/\/$/, "")}/v1/live?cameras=${ids.join(",")}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3_000) });
  if (!r.ok) throw new Error(`AI service answered ${r.status}`);
  return ((await r.json()) as { cameras: Record<string, LiveFrame> }).cameras;
});

type Point = [number, number];
type Schedule = { tz?: string; windows: { days?: number[]; start: string; end: string }[] } | null;
export type CheckRule = { id: string; name: string; detection_type: string; object_classes: string[]; confidence_threshold: number;
  schedule: Schedule; zone_name: string | null; zone_polygon: Point[] | null; params?: { countMode?: "above" | "below"; people?: number } };

/** Same rules as services/ai/lensmon_ai/schedule.py: overnight windows belong to the day they start on. */
export function scheduleActive(s: Schedule, at: Date): boolean {
  if (!s?.windows?.length) return true;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: s.tz || "Asia/Kolkata", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(at).map((p) => [p.type, p.value]));
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday!) + 1;
  const prev = day === 1 ? 7 : day - 1;
  const m = Number(parts.hour) * 60 + Number(parts.minute);
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  return s.windows.some((w) => {
    const days = w.days?.length ? w.days : [1, 2, 3, 4, 5, 6, 7];
    const a = mins(w.start), b = mins(w.end);
    if (a === b) return days.includes(day);
    if (a < b) return days.includes(day) && m >= a && m < b;
    return (days.includes(day) && m >= a) || (days.includes(prev) && m < b);
  });
}

export function inPolygon([x, y]: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const CLASSES: Record<string, readonly string[]> = { person: ["person"], intrusion: ["person"], loitering: ["person"], vehicle: VEHICLE_CLASSES };
const pct = (n: number) => `${Math.round(n * 100)}%`;
const clock = (t: string) => { const h = Number(t.slice(0, 2)); return `${h % 12 || 12}:${t.slice(3)} ${h < 12 ? "am" : "pm"}`; };
const hours = (s: Schedule) => (s?.windows ?? []).map((w) => (w.start === w.end ? "all day" : `${clock(w.start)} to ${clock(w.end)}`)).join(", ");

export function seenText(dets: Detection[]): string {
  const n = new Map<string, number>();
  for (const d of dets) n.set(d.label, (n.get(d.label) ?? 0) + 1);
  const many = (l: string, c: number) => (c === 1 ? l : l === "person" ? "people" : l === "bus" ? "buses" : `${l}s`);
  return n.size ? [...n].map(([l, c]) => `${c} ${many(l, c)}`).join(", ") : "No person or vehicle";
}

/** Why each rule does or does not match this one picture. */
export function ruleResult(r: CheckRule, dets: Detection[], exclude: Point[][], now: Date): { match: boolean; reason: string } {
  if (!scheduleActive(r.schedule, now)) return { match: false, reason: `This rule works only ${hours(r.schedule)} (India time), so it is resting now.` };
  if (r.detection_type === "area_check") return { match: false, reason: `Comparing "${r.zone_name}" with its approved photo all the time. See the result on the live view.` };
  if (r.detection_type === "people_count") {
    const below = r.params?.countMode === "below", limit = r.params?.people ?? 0;
    const conf = below ? Math.min(0.35, r.confidence_threshold) : r.confidence_threshold;
    const inside = ([x, y]: Point) => !r.zone_polygon || inPolygon([x, y], r.zone_polygon);
    const n = dets.filter((d) => {
      const x = (d.box[0] + d.box[2]) / 2;
      return d.label === "person" && d.confidence >= conf && !exclude.some((z) => inPolygon([x, d.box[3]], z)) && (inside([x, d.box[3]]) || inside([x, (d.box[1] + d.box[3]) / 2]));
    }).length;
    return { match: false, reason: `${n} ${n === 1 ? "person" : "people"} seen${r.zone_name ? ` in "${r.zone_name}"` : ""}. An alert comes only if there are ${below ? `fewer than ${limit}` : `more than ${limit}`} for the time you set.` };
  }
  if (r.detection_type === "ppe") return { match: false, reason: "Checking what people wear. AI looks at each person several times before an alert, so one photo is not enough." };
  const classes = CLASSES[r.detection_type];
  if (!classes) return { match: false, reason: "Watching the camera for covering, turning or blur. This needs video over time, so one photo cannot show it." };
  const what = r.detection_type === "vehicle" ? "vehicle" : "person";
  const wanted = r.object_classes.length ? r.object_classes : classes;
  const found = dets.filter((d) => wanted.includes(d.label));
  if (!found.length) return { match: false, reason: `No ${what} in this photo.` };
  const sure = found.filter((d) => d.confidence >= r.confidence_threshold);
  if (!sure.length) return { match: false, reason: `A ${what} may be there, but AI is only ${pct(Math.max(...found.map((d) => d.confidence)))} sure. The rule needs ${pct(r.confidence_threshold)}.` };
  const foot = (d: Detection): Point => [(d.box[0] + d.box[2]) / 2, d.box[3]];
  const watched = sure.filter((d) => !exclude.some((z) => inPolygon(foot(d), z)));
  if (!watched.length) return { match: false, reason: `The ${what} is standing in an ignored area.` };
  const hit = r.zone_polygon ? watched.filter((d) => inPolygon(foot(d), r.zone_polygon!)) : watched;
  if (!hit.length) return { match: false, reason: `The ${what} is outside the zone "${r.zone_name}".` };
  const where = r.zone_name ? ` in "${r.zone_name}"` : "";
  if (r.detection_type === "loitering") return { match: false, reason: `Person seen${where}. An alert comes only if the person stays for the time you set.` };
  return { match: true, reason: `${seenText(hit)} seen${where} (${pct(Math.max(...hit.map((d) => d.confidence)))} sure).` };
}

export type CheckInput = {
  cameraStatus: string; aiEnabled: boolean; aiStatus: string; aiMessage: string | null; aiLastSeen: Date | null;
  planActive: boolean; planTypes: string[]; rules: CheckRule[]; exclude: Point[][]; detections: Detection[] | null; hasPhoto: boolean; now: Date;
};
export type Verdict = { state: "alert" | "ok" | "problem"; code: string; title: string; reason: string };

export function verdict(i: CheckInput): Verdict {
  const no = (code: string, title: string, reason: string): Verdict => ({ state: "problem", code, title, reason });
  if (!i.planActive) return no("subscription", "AI not working", "Your subscription is not active.");
  if (!i.planTypes.length) return no("plan", "AI not working", "Your plan does not include AI analysis.");
  if (!i.hasPhoto) return no("no_video", "No photo", i.cameraStatus === "offline" ? "The camera is offline, so AI has no video to check." : "The camera did not send video just now, so AI has nothing to check.");
  if (!i.aiEnabled) return no("ai_off", "AI not working", "AI is turned off for this camera.");
  if (!i.rules.length) return no("no_rule", "AI not working", "This camera has no active alert rule, so AI does not know what to alert on.");
  if (!i.detections) return no("engine", "AI not working", "The AI engine did not answer. Try again in a minute.");
  if (i.aiStatus === "error") return no("engine", "AI not working", i.aiMessage ?? "The AI engine reported a problem with this camera.");
  const quiet = !i.aiLastSeen || i.now.getTime() - i.aiLastSeen.getTime() > 5 * 60_000;
  if (i.aiStatus === "pending" || !i.aiLastSeen) return { state: "ok", code: "starting", title: "AI is starting", reason: "AI was just turned on. It picks up the camera within about a minute." };
  if (quiet) return no("engine", "AI not working", "The AI engine has not checked this camera for more than 5 minutes.");
  const results = i.rules.map((r) => ({ r, ...ruleResult(r, i.detections!, i.exclude, i.now) }));
  const hit = results.find((x) => x.match);
  if (hit) return { state: "alert", code: "match", title: `Matches rule: ${hit.r.name}`, reason: hit.reason };
  const main = results.find((x) => CLASSES[x.r.detection_type]) ?? results[0]!;
  return { state: "ok", code: scheduleActive(main.r.schedule, i.now) ? "clear" : "resting", title: "AI working, no alert now", reason: main.reason };
}
