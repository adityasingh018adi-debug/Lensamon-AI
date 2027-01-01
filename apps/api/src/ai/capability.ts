/**
 * What AI can honestly do on one camera, per kind of detection.
 *
 * model_unavailable        no AI model for this passed a test, so nothing is claimed
 * insufficient_visibility  the picture (light, blur, size, view) is not good enough
 * needs_calibration        an area or photo is missing, the camera moved, or a person said the test was wrong
 * testing_required         it can run, but nobody has confirmed yet that it sees correctly on this camera
 * supported                confirmed on this camera, and no rule is running
 * active                   confirmed on this camera, and running now
 */
import { CLOTHING, CLOTHING_NAME, type Clothing } from "./clothing.js";

export const DETECTIONS = ["head", "uniform", "shoes", "gloves", "mask", "handwashing", "restricted", "unsafe", "people", "area", "tamper"] as const;
export type Detection = (typeof DETECTIONS)[number];
export const DETECTION_NAME: Record<Detection, string> = { ...CLOTHING_NAME, handwashing: "Handwashing", restricted: "Restricted area", unsafe: "Unsafe behaviour", people: "People and staff count", area: "Clean and clear area", tamper: "Camera covered or moved" };
export type CapStatus = "model_unavailable" | "insufficient_visibility" | "needs_calibration" | "testing_required" | "supported" | "active";

export type CapInput = {
  online: boolean; aiOn: boolean; aiRunning: boolean;
  /** Null: not measured in the last two hours. */
  quality: { issues: string[]; height: number; personPx: number | null; night: boolean } | null;
  placement: string | null;
  rules: { type: string; items: string[]; enabled: boolean; zoneAt: Date | null; reference: boolean }[];
  /** Newest test of each clothing check this company taught, and how many photos it marked. */
  taught: Partial<Record<Clothing, { passed: boolean; caughtPct: number }>>; marked: number;
  tests: Partial<Record<Detection, { correct: boolean; at: Date }>>;
  /** Alerts people marked in the last 30 days. */
  marks: Partial<Record<Detection, { real: number; wrong: number }>>;
};
export type Capability = { key: Detection; name: string; status: CapStatus; reason: string; running: boolean; fix: "teach" | "rules" | "picture" | "test" | null };

const TYPES: Record<string, Detection> = { intrusion: "restricted", people_count: "people", person: "people", area_check: "area", tamper: "tamper", obstruction: "tamper", hand_hygiene: "handwashing" };
export const detectionsOf = (type: string, items: string[] = []): Detection[] => (type === "ppe" ? items.map((i) => (i === "hairnet" ? "head" : i)).filter((i): i is Clothing => (CLOTHING as readonly string[]).includes(i)) : TYPES[type] ? [TYPES[type]!] : []);

export const MIN_PERSON = 48, MIN_PERSON_CLOTHING = 170, MIN_HEIGHT = 288;
const TEST_DAYS = 90, MIN_MARKS = 10;
const PICTURE: Record<string, string> = { covered: "The camera looks covered or black.", dark: "The picture is too dark.", overexposed: "Too much of the picture is burnt out by light.", low_contrast: "The picture is flat: steam, fog or a dirty cover.", blurry: "The picture is blurred.", obstructed: "Something blocks part of the view.", unstable: "The video keeps stopping." };
/** What stops each detection. A person can still be counted in a picture where nobody could judge a hairnet. */
const BLOCKS = (d: Detection) => (d === "tamper" ? [] : (CLOTHING as readonly string[]).includes(d) || d === "area" ? Object.keys(PICTURE) : ["covered", "dark", "blurry", "low_contrast", "unstable"]);

export function capability(key: Detection, i: CapInput, now = new Date()): Capability {
  const mine = i.rules.filter((r) => detectionsOf(r.type, r.items).includes(key)), on = mine.filter((r) => r.enabled);
  const running = on.length > 0 && i.aiRunning && i.online;
  const out = (status: CapStatus, reason: string, fix: Capability["fix"] = null): Capability => ({ key, name: DETECTION_NAME[key], status, reason, running: running && status !== "model_unavailable", fix });
  const cloth = (CLOTHING as readonly string[]).includes(key);

  if (key === "handwashing") return out("model_unavailable", "No handwashing model has passed a real test yet. Standing at a sink is not proof of washing, so Lensmon does not count it.");
  if (key === "unsafe") return out("model_unavailable", "Falls, fights, running and smoking are not detected. Use restricted areas and people count for dangerous places.");
  if (cloth) {
    const t = i.taught[key as Clothing];
    if (!t?.passed) return out("model_unavailable", t ? `The last test found only ${Math.round(t.caughtPct)}% of missing items, which is not enough. Mark more photos.` : i.marked ? `AI is still learning this from your kitchen. Photos marked so far: ${i.marked}.` : "AI must first learn this from photos of your own kitchen.", "teach");
  }

  const q = i.quality;
  if (q) {
    const bad = BLOCKS(key).filter((x) => q.issues.includes(x));
    if (bad.length) return out("insufficient_visibility", PICTURE[bad[0]!]!, "picture");
    if (key !== "tamper" && q.height < MIN_HEIGHT) return out("insufficient_visibility", `The video is only ${q.height} lines high. Raise the sub-stream to at least 704×576.`, "picture");
    const need = cloth ? MIN_PERSON_CLOTHING : ["restricted", "people"].includes(key) ? MIN_PERSON : 0;
    if (need && q.personPx != null && q.personPx < need) return out("insufficient_visibility", `People are about ${q.personPx} pixels tall here. This check needs ${need}. Use a closer camera or a sharper stream.`, "picture");
    if (cloth && q.night) return out("insufficient_visibility", "The camera is in night mode without colour, so clothes cannot be judged.", "picture");
  }
  if (cloth && i.placement === "sink") return out("insufficient_visibility", "This camera looks at a sink, not at whole people.", "picture");

  if (q?.issues.includes("moved") && key !== "tamper") return out("needs_calibration", "The camera was moved or turned. Check its areas again.", "rules");
  if (key === "restricted" && !mine.some((r) => r.zoneAt)) return out("needs_calibration", "Draw the restricted area first.", "rules");
  if (key === "area" && !mine.some((r) => r.zoneAt)) return out("needs_calibration", "Draw the area to check first.", "rules");
  if (key === "area" && !mine.some((r) => r.reference)) return out("needs_calibration", "Take the approved photo of the clean area.", "rules");

  const zoneAt = Math.max(0, ...mine.map((r) => r.zoneAt?.getTime() ?? 0));
  const t = i.tests[key], valid = t && now.getTime() - t.at.getTime() < TEST_DAYS * 86_400_000 && t.at.getTime() >= zoneAt;
  const m = i.marks[key], marked = m ? m.real + m.wrong : 0, good = marked >= MIN_MARKS && m!.real / marked >= 0.8;
  if (valid && !t.correct) return out("needs_calibration", "The last test on this camera was wrong. Adjust the rule or area, then test again.", "rules");
  if (marked >= MIN_MARKS && m!.real / marked < 0.5) return out("needs_calibration", `${m!.wrong} of the last ${marked} checked alerts were false alarms.`, "rules");
  if (!q) return out("testing_required", i.online ? "The picture quality is not measured yet." : "The camera is not online, so it cannot be tested.", i.online ? "test" : null);
  if (!valid && !good) return out("testing_required", running ? "The rule is running, but nobody has confirmed yet that it sees correctly here." : t ? "The last test is too old, or the area was changed since." : "Not tested on this camera yet.", "test");
  const proof = good ? `${m!.real} of ${marked} checked alerts were right.` : "A person confirmed it on this camera.";
  if (running) return out("active", proof);
  return out("supported", `${proof} ${on.length ? (i.aiOn ? "The rule is on, but AI is not running now." : "AI is turned off for this camera.") : "No rule is turned on."}`, "rules");
}
