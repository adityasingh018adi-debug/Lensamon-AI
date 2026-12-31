/** Validation for AI rules and zones (normalised coordinates, schedules, per-type parameters). */
import { z } from "zod";
import { RULE_TYPES } from "./plan.js";
import { PPE_ITEMS } from "./modules.js";

const point = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);
export const polygon = z.array(point).min(3).max(32);

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour)");
const validTz = (tz: string) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } };
export const schedule = z.object({
  tz: z.string().max(64).refine(validTz, "Unknown time zone").default("Asia/Kolkata"),
  windows: z.array(z.object({ days: z.array(z.number().int().min(1).max(7)).min(1).max(7), start: hhmm, end: hhmm })).min(1).max(14),
}).nullable();

export const zoneSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["include", "exclude"]).default("include"),
  polygon,
});

export const VEHICLE_CLASSES = ["car", "motorcycle", "bus", "truck"] as const;

export const ruleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  detectionType: z.enum(RULE_TYPES),
  zoneId: z.string().uuid().nullable().default(null),
  objectClasses: z.array(z.enum(VEHICLE_CLASSES)).max(4).default([]),
  confidenceThreshold: z.number().min(0.2).max(0.95).default(0.5),
  minDurationSec: z.number().int().min(0).max(3600).default(0),
  cooldownSec: z.number().int().min(10).max(86400).default(300),
  priority: z.enum(["critical", "high", "medium", "low"]).default("medium"),
  notifyChannels: z.array(z.enum(["in_app", "email"])).min(1).max(2).default(["in_app"]),
  schedule: schedule.default(null),
  params: z.object({
    dwellSec: z.number().int().min(5).max(3600).optional(),
    minHits: z.number().int().min(1).max(10).optional(),
    // PPE: the items required in the zone (or the whole picture).
    ppeItems: z.array(z.enum(PPE_ITEMS)).min(1).max(4).optional(),
    // Hand hygiene: a wash counts after minWashSec of washing; entering the area needs a wash within windowMin.
    minWashSec: z.number().int().min(10).max(120).optional(),
    windowMin: z.number().int().min(5).max(240).optional(),
    targetRatePct: z.number().int().min(50).max(100).optional(),
    entryZoneId: z.string().uuid().optional(),
    // Area check: "items" = keep the area clear, "clean" = should look like the clean photo.
    mode: z.enum(["items", "clean"]).optional(),
    minChangedPct: z.number().int().min(3).max(80).optional(),
    // People count: alert when more than, or fewer than, this many people are in the area.
    countMode: z.enum(["above", "below"]).optional(),
    people: z.number().int().min(0).max(50).optional(),
  }).default({}),
  isEnabled: z.boolean().default(true),
}).superRefine((r, ctx) => {
  if (r.detectionType === "intrusion" && !r.zoneId) ctx.addIssue({ code: "custom", path: ["zoneId"], message: "Intrusion rules need a zone: draw the restricted area first" });
  if (["tamper", "obstruction"].includes(r.detectionType) && r.zoneId) ctx.addIssue({ code: "custom", path: ["zoneId"], message: "Tamper rules watch the whole picture and cannot use a zone" });
  if (r.detectionType === "area_check" && !r.zoneId) ctx.addIssue({ code: "custom", path: ["zoneId"], message: "Draw the area to check first" });
  if (r.detectionType !== "area_check" && (r.params.mode || r.params.minChangedPct !== undefined)) ctx.addIssue({ code: "custom", path: ["params"], message: "Area settings apply only to area checks" });
  if (r.detectionType === "people_count") {
    if (!r.params.countMode || r.params.people === undefined) ctx.addIssue({ code: "custom", path: ["params", "people"], message: "Choose how many people" });
    else if (r.params.countMode === "below" && r.params.people < 1) ctx.addIssue({ code: "custom", path: ["params", "people"], message: "At least 1 person must be needed" });
    // The detector misses people for a moment now and then; a very short time would alert on that.
    if (r.params.countMode === "below" && r.minDurationSec < 30) ctx.addIssue({ code: "custom", path: ["minDurationSec"], message: "Use at least 30 seconds for a missing-staff rule" });
  } else if (r.params.countMode || r.params.people !== undefined) ctx.addIssue({ code: "custom", path: ["params"], message: "People settings apply only to people-count rules" });
  if (r.detectionType === "ppe" && !r.params.ppeItems?.length) ctx.addIssue({ code: "custom", path: ["params", "ppeItems"], message: "Choose at least one required item" });
  if (r.detectionType !== "ppe" && r.params.ppeItems) ctx.addIssue({ code: "custom", path: ["params", "ppeItems"], message: "Required items apply only to PPE rules" });
  if (r.detectionType === "hand_hygiene" && !r.zoneId) ctx.addIssue({ code: "custom", path: ["zoneId"], message: "Hand-hygiene rules need a zone around the sink" });
  const hygieneOnly = ["minWashSec", "windowMin", "targetRatePct", "entryZoneId"] as const;
  if (r.detectionType !== "hand_hygiene" && hygieneOnly.some((k) => r.params[k] !== undefined)) ctx.addIssue({ code: "custom", path: ["params"], message: "Washing settings apply only to hand-hygiene rules" });
  if (r.params.entryZoneId && r.params.entryZoneId === r.zoneId) ctx.addIssue({ code: "custom", path: ["params", "entryZoneId"], message: "The entry zone must be different from the sink zone" });
  if (r.objectClasses.length && r.detectionType !== "vehicle") ctx.addIssue({ code: "custom", path: ["objectClasses"], message: "Vehicle types apply only to vehicle rules" });
});
export type RuleInput = z.infer<typeof ruleSchema>;

/** Sensible defaults the UI pre-fills per type (tamper needs a few seconds to rule out glitches). */
export const RULE_DEFAULTS: Record<string, Partial<RuleInput>> = {
  person: { minDurationSec: 0, cooldownSec: 300, priority: "medium" },
  vehicle: { minDurationSec: 0, cooldownSec: 300, priority: "low" },
  intrusion: { minDurationSec: 2, cooldownSec: 120, priority: "high" },
  loitering: { cooldownSec: 600, priority: "medium", params: { dwellSec: 60 } },
  tamper: { minDurationSec: 10, cooldownSec: 1800, priority: "high" },
  obstruction: { minDurationSec: 15, cooldownSec: 1800, priority: "medium" },
  area_check: { minDurationSec: 120, cooldownSec: 1800, priority: "medium", params: { mode: "items", minChangedPct: 10 } },
  people_count: { minDurationSec: 300, cooldownSec: 1800, priority: "medium", params: { countMode: "below", people: 1 } },
  ppe: { minDurationSec: 3, cooldownSec: 600, priority: "medium", params: { ppeItems: ["mask", "hairnet"] } },
  hand_hygiene: { cooldownSec: 900, priority: "medium", params: { minWashSec: 20, windowMin: 30, targetRatePct: 90 } },
};

/** What a people-count alert is about, from the label the AI service sends. */
const COUNT_LABEL: Record<string, string> = { people_low: "Staff missing", people_many: "Too many people", people_long: "Someone there too long" };
export const alertLabel = (type: string, label: string | null): string | undefined => (type === "people_count" && label && COUNT_LABEL[label]) || TYPE_LABEL[type as keyof typeof TYPE_LABEL];

export const TYPE_LABEL: Record<string, string> = {
  person: "Person detected", vehicle: "Vehicle detected", intrusion: "Intrusion", loitering: "Loitering",
  tamper: "Camera tampering", obstruction: "Camera view blocked",
  area_check: "Area not clear or clean", people_count: "Staff missing or crowd",
  ppe: "PPE missing", hand_hygiene: "Hand hygiene",
};
