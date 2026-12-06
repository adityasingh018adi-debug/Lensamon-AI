/** Validation for AI rules and zones (normalised coordinates, schedules, per-type parameters). */
import { z } from "zod";
import { RULE_TYPES } from "./plan.js";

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
  }).default({}),
  isEnabled: z.boolean().default(true),
}).superRefine((r, ctx) => {
  if (r.detectionType === "intrusion" && !r.zoneId) ctx.addIssue({ code: "custom", path: ["zoneId"], message: "Intrusion rules need a zone: draw the restricted area first" });
  if (["tamper", "obstruction"].includes(r.detectionType) && r.zoneId) ctx.addIssue({ code: "custom", path: ["zoneId"], message: "Tamper rules watch the whole picture and cannot use a zone" });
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
};

export const TYPE_LABEL: Record<string, string> = {
  person: "Person detected", vehicle: "Vehicle detected", intrusion: "Intrusion", loitering: "Loitering",
  tamper: "Camera tampering", obstruction: "Camera view blocked",
};
