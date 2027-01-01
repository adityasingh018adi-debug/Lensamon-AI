"use client";
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button, Field, Input, Modal, Select } from "@/components/ui";
import { PRIORITIES, TYPE_HELP, priorityLabel } from "@/components/ai";
import type { AiSetup } from "./page";

export type Schedule = { tz: string; windows: { days: number[]; start: string; end: string }[] } | null;
export type Rule = {
  id: string; camera_id: string; zone_id: string | null; name: string; detection_type: string; object_classes: string[];
  confidence_threshold: number; schedule: Schedule; min_duration_sec: number; cooldown_sec: number; priority: string;
  notify_channels: string[]; params: RuleParams; is_enabled: boolean;
};
type RuleParams = { dwellSec?: number; minHits?: number; ppeItems?: string[]; minWashSec?: number; windowMin?: number; targetRatePct?: number; entryZoneId?: string; mode?: "items" | "clean"; minChangedPct?: number; countMode?: "above" | "below"; people?: number };
export type RuleType = { type: string; label: string; allowed: boolean; module?: boolean; released?: boolean;
  defaults: Partial<{ minDurationSec: number; cooldownSec: number; priority: string; params: RuleParams }> };

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const VEHICLES = [["car", "Cars"], ["motorcycle", "Motorcycles"], ["bus", "Buses"], ["truck", "Trucks"]] as const;
const NO_ZONE = new Set(["tamper", "obstruction"]);
const ZONE_REQUIRED = new Set(["intrusion", "hand_hygiene", "area_check"]);
const PPE = [["head", "Cap or hairnet"], ["uniform", "Uniform"], ["shoes", "Kitchen shoes"], ["mask", "Mask"], ["gloves", "Gloves"]] as const;

type Form = {
  name: string; type: string; zoneId: string; classes: string[]; confidence: number; minDuration: number; dwell: number;
  cooldown: number; priority: string; email: boolean; scheduled: boolean; windows: { days: number[]; start: string; end: string }[]; enabled: boolean;
  ppeItems: string[]; minWash: number; windowMin: number; targetRate: number; entryZoneId: string; mode: "items" | "clean"; minChanged: number; countMode: "above" | "below"; people: number;
};

export function RuleEditor({ cameraId, setup, rule, onClose, onSaved }: {
  cameraId: string; setup: AiSetup; rule: Rule | null; onClose: () => void; onSaved: (msg: string) => void;
}) {
  const firstType = setup.ruleTypes.find((t) => t.allowed)?.type ?? "person";
  const fromType = (type: string): Partial<Form> => {
    const d = setup.ruleTypes.find((t) => t.type === type)?.defaults ?? {};
    return { minDuration: d.minDurationSec ?? 0, cooldown: d.cooldownSec ?? 300, priority: d.priority ?? "medium", dwell: d.params?.dwellSec ?? 60,
      ppeItems: setup.taught.slice(0, 1), minWash: d.params?.minWashSec ?? 20, windowMin: d.params?.windowMin ?? 30, targetRate: d.params?.targetRatePct ?? 90, mode: d.params?.mode ?? "items", minChanged: d.params?.minChangedPct ?? 10,
      countMode: d.params?.countMode ?? "below", people: d.params?.people ?? 1 };
  };
  const [f, setF] = useState<Form>(() => rule ? {
    name: rule.name, type: rule.detection_type, zoneId: rule.zone_id ?? "", classes: rule.object_classes, confidence: rule.confidence_threshold,
    minDuration: rule.min_duration_sec, dwell: rule.params.dwellSec ?? 60, cooldown: rule.cooldown_sec, priority: rule.priority,
    email: rule.notify_channels.includes("email"), scheduled: !!rule.schedule, windows: rule.schedule?.windows ?? [{ days: [1, 2, 3, 4, 5, 6, 7], start: "22:00", end: "06:00" }],
    enabled: rule.is_enabled, ppeItems: rule.params.ppeItems ?? [], minWash: rule.params.minWashSec ?? 20, windowMin: rule.params.windowMin ?? 30,
    targetRate: rule.params.targetRatePct ?? 90, entryZoneId: rule.params.entryZoneId ?? "",
    mode: rule.params.mode ?? "items", minChanged: rule.params.minChangedPct ?? 10, countMode: rule.params.countMode ?? "below", people: rule.params.people ?? 1,
  } : {
    name: "", type: firstType, zoneId: "", classes: [], confidence: 0.5, minDuration: 0, dwell: 60, cooldown: 300, priority: "medium", email: false,
    scheduled: false, windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: "22:00", end: "06:00" }], enabled: true,
    ppeItems: [], minWash: 20, windowMin: 30, targetRate: 90, entryZoneId: "", mode: "items", minChanged: 10, countMode: "below", people: 1, ...fromType(firstType),
  });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const includeZones = setup.zones.filter((z) => z.kind === "include");
  const typeInfo = setup.ruleTypes.find((t) => t.type === f.type);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (f.scheduled && f.windows.some((w) => !w.days.length)) return setErr("Each time window needs at least one day.");
    if (f.type === "ppe" && !f.ppeItems.length) return setErr("Choose at least one required item.");
    const body = {
      name: f.name.trim(), detectionType: f.type, zoneId: NO_ZONE.has(f.type) ? null : f.zoneId || null,
      objectClasses: f.type === "vehicle" ? f.classes : [], confidenceThreshold: f.confidence,
      minDurationSec: f.type === "loitering" ? 0 : f.minDuration, cooldownSec: f.cooldown, priority: f.priority,
      notifyChannels: f.email ? ["in_app", "email"] : ["in_app"],
      schedule: f.scheduled ? { tz: "Asia/Kolkata", windows: f.windows } : null,
      params: f.type === "loitering" ? { dwellSec: f.dwell }
        : f.type === "area_check" ? { mode: f.mode, minChangedPct: f.minChanged }
        : f.type === "people_count" ? { countMode: f.countMode, people: f.people }
        : f.type === "ppe" ? { ppeItems: f.ppeItems }
        : f.type === "hand_hygiene" ? { minWashSec: f.minWash, windowMin: f.windowMin, targetRatePct: f.targetRate, ...(f.entryZoneId ? { entryZoneId: f.entryZoneId } : {}) }
        : {},
      isEnabled: f.enabled,
    };
    setBusy(true);
    try {
      if (rule) await api(`/tenant/rules/${rule.id}`, { method: "PATCH", body });
      else await api(`/tenant/cameras/${cameraId}/rules`, { method: "POST", body });
      onSaved(rule ? "Rule updated." : setup.camera.ai_enabled ? "Rule added. The AI service picks it up within a minute." : "Rule added. It starts working when you turn on AI analysis for this camera.");
    } catch (x) { setErr(errorMessage(x)); } finally { setBusy(false); }
  };

  return (
    <Modal open title={rule ? "Edit rule" : "Add rule"} onClose={onClose} width="max-w-2xl">
      <form onSubmit={submit} className="space-y-4">
        {err && <Alert tone="critical">{err}</Alert>}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="What to detect" hint={TYPE_HELP[f.type]}>
            <Select value={f.type} onChange={(e) => set({ type: e.target.value, ...(rule ? {} : fromType(e.target.value)) })}>
              {setup.ruleTypes.map((t) => <option key={t.type} value={t.type} disabled={!t.allowed}>{t.label}{t.released === false ? " (coming later)" : t.allowed ? "" : " (not in your plan)"}</option>)}
            </Select>
          </Field>
          <Field label="Rule name"><Input required maxLength={120} value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={`e.g. ${typeInfo?.label ?? "Alert"} at night`} /></Field>
        </div>

        {!NO_ZONE.has(f.type) && (
          <Field label={f.type === "intrusion" ? "Restricted zone (required)" : f.type === "area_check" ? "Area to check (required)" : f.type === "hand_hygiene" ? "Sink zone (required)" : "Zone"}
            hint={!includeZones.length ? "Draw a zone on the camera picture first." : f.type === "hand_hygiene" ? "Draw it around the basin and tap, where hands are washed."
              : f.type === "area_check" ? "Then take its photo in the Zones list while it is clear and clean."
              : "Only people or vehicles whose feet/base are inside the zone count."}>
            <Select value={f.zoneId} onChange={(e) => set({ zoneId: e.target.value })} required={ZONE_REQUIRED.has(f.type)}>
              <option value="">{ZONE_REQUIRED.has(f.type) ? "Choose a zone…" : "Whole picture"}</option>
              {includeZones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </Select>
          </Field>
        )}

        {f.type === "area_check" && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="What it is for">
              <Select value={f.mode} onChange={(e) => set({ mode: e.target.value as Form["mode"] })}>
                <option value="items">Keep clear: nothing may be left here</option>
                <option value="clean">Cleanliness: should look like the clean photo</option>
              </Select>
            </Field>
            <Field label="Alert when this much looks different (%)" hint="Lower finds smaller things but gives more false alarms.">
              <Input type="number" min={3} max={80} required value={f.minChanged} onChange={(e) => set({ minChanged: Number(e.target.value) })} />
            </Field>
          </div>
        )}

        {f.type === "people_count" && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Alert when there are">
              <Select value={f.countMode} onChange={(e) => set({ countMode: e.target.value as Form["countMode"], people: e.target.value === "below" ? Math.max(1, f.people) : f.people })}>
                <option value="below">Fewer people than</option>
                <option value="above">More people than</option>
              </Select>
            </Field>
            <Field label="People" hint={f.countMode === "below" ? "1 = alert when nobody is there" : "0 = alert when anyone stays for the time below"}>
              <Input type="number" min={f.countMode === "below" ? 1 : 0} max={50} required value={f.people} onChange={(e) => set({ people: Number(e.target.value) })} />
            </Field>
          </div>
        )}

        {f.type === "ppe" && (
          <fieldset>
            <legend className="mb-1.5 text-xs font-medium text-ink-200">Required in this area</legend>
            <div className="flex flex-wrap gap-4 text-sm text-ink-200">
              {PPE.filter(([v]) => setup.taught.includes(v) || f.ppeItems.includes(v)).map(([v, label]) => (
                <label key={v} className="flex items-center gap-2"><input type="checkbox" checked={f.ppeItems.includes(v)}
                  onChange={(e) => set({ ppeItems: e.target.checked ? [...f.ppeItems, v] : f.ppeItems.filter((x) => x !== v) })} /> {label}</label>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-ink-400">Checked on people, not faces. No one is identified.</p>
          </fieldset>
        )}

        {f.type === "hand_hygiene" && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="A wash counts after (seconds)" hint="Hands rubbed under the water for this long. WHO guidance is 20–30 s.">
              <Input type="number" min={10} max={120} required value={f.minWash} onChange={(e) => set({ minWash: Number(e.target.value) })} />
            </Field>
            <Field label="Wash needed within (minutes)" hint="Before entering the area, or again after this long inside.">
              <Input type="number" min={5} max={240} required value={f.windowMin} onChange={(e) => set({ windowMin: Number(e.target.value) })} />
            </Field>
            <Field label="Entry zone (optional)" hint="If the door is in this camera's view, Lensmon can follow each person from sink to door.">
              <Select value={f.entryZoneId} onChange={(e) => set({ entryZoneId: e.target.value })}>
                <option value="">Not in view: report the wash rate only</option>
                {includeZones.filter((z) => z.id !== f.zoneId).map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
              </Select>
            </Field>
            <Field label="Target wash rate (%)" hint="Alert when completed washes fall below this share of entries.">
              <Input type="number" min={50} max={100} required value={f.targetRate} onChange={(e) => set({ targetRate: Number(e.target.value) })} />
            </Field>
          </div>
        )}

        {f.type === "vehicle" && (
          <fieldset>
            <legend className="mb-1.5 text-xs font-medium text-ink-200">Vehicle types (none ticked = all)</legend>
            <div className="flex flex-wrap gap-4 text-sm text-ink-200">
              {VEHICLES.map(([v, label]) => (
                <label key={v} className="flex items-center gap-2"><input type="checkbox" checked={f.classes.includes(v)}
                  onChange={(e) => set({ classes: e.target.checked ? [...f.classes, v] : f.classes.filter((x) => x !== v) })} /> {label}</label>
              ))}
            </div>
          </fieldset>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {f.type === "loitering" ? (
            <Field label="Alert after staying (seconds)"><Input type="number" min={5} max={3600} required value={f.dwell} onChange={(e) => set({ dwell: Number(e.target.value) })} /></Field>
          ) : (
            <Field label="Must last (seconds)" hint={f.type === "people_count" && f.countMode === "below" ? "At least 30" : "0 = alert at once"}><Input type="number" min={f.type === "people_count" && f.countMode === "below" ? 30 : 0} max={3600} required value={f.minDuration} onChange={(e) => set({ minDuration: Number(e.target.value) })} /></Field>
          )}
          <Field label="Quiet time after an alert (s)" hint="No new alert from this rule during this time">
            <Input type="number" min={10} max={86400} required value={f.cooldown} onChange={(e) => set({ cooldown: Number(e.target.value) })} />
          </Field>
          <Field label="Priority">
            <Select value={f.priority} onChange={(e) => set({ priority: e.target.value })}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p)}</option>)}
            </Select>
          </Field>
        </div>

        {!NO_ZONE.has(f.type) && f.type !== "area_check" && (
          <Field label={`Minimum confidence: ${Math.round(f.confidence * 100)}%`} hint="Higher means fewer false alarms but more missed detections.">
            <input type="range" min={0.2} max={0.95} step={0.05} value={f.confidence} onChange={(e) => set({ confidence: Number(e.target.value) })} className="w-full accent-accent-400" />
          </Field>
        )}

        <fieldset className="rounded-lg border border-ink-700 p-3">
          <legend className="px-1 text-xs font-medium text-ink-200">When</legend>
          <div className="flex gap-4 text-sm text-ink-200">
            <label className="flex items-center gap-2"><input type="radio" checked={!f.scheduled} onChange={() => set({ scheduled: false })} /> Always</label>
            <label className="flex items-center gap-2"><input type="radio" checked={f.scheduled} onChange={() => set({ scheduled: true })} /> Only at these times (India time)</label>
          </div>
          {f.scheduled && (
            <div className="mt-3 space-y-3">
              {f.windows.map((w, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2 rounded-md bg-ink-900 p-2">
                  <div className="flex gap-1">
                    {DAYS.map((d, di) => {
                      const day = di + 1, on = w.days.includes(day);
                      return <button type="button" key={d} aria-pressed={on} onClick={() => set({ windows: f.windows.map((x, j) => j !== i ? x : { ...x, days: on ? x.days.filter((y) => y !== day) : [...x.days, day].sort() }) })}
                        className={on ? "rounded px-2 py-1 text-xs bg-accent-500/20 text-accent-200 ring-1 ring-accent-500/40" : "rounded px-2 py-1 text-xs text-ink-400 ring-1 ring-ink-600"}>{d}</button>;
                    })}
                  </div>
                  <Input type="time" aria-label="From" className="w-28" required value={w.start} onChange={(e) => set({ windows: f.windows.map((x, j) => j === i ? { ...x, start: e.target.value } : x) })} />
                  <span className="text-xs text-ink-400">to</span>
                  <Input type="time" aria-label="To" className="w-28" required value={w.end} onChange={(e) => set({ windows: f.windows.map((x, j) => j === i ? { ...x, end: e.target.value } : x) })} />
                  {f.windows.length > 1 && <button type="button" aria-label="Remove time window" className="p-1 text-ink-400 hover:text-strong" onClick={() => set({ windows: f.windows.filter((_, j) => j !== i) })}><X className="size-4" /></button>}
                </div>
              ))}
              <p className="text-xs text-ink-400">A window that ends before it starts (e.g. 22:00 to 06:00) runs overnight and belongs to the day it starts.</p>
              {f.windows.length < 14 && <Button type="button" variant="ghost" onClick={() => set({ windows: [...f.windows, { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" }] })}><Plus className="size-4" /> Add time window</Button>}
            </div>
          )}
        </fieldset>

        <div className="flex flex-wrap gap-4 text-sm text-ink-200">
          <label className="flex items-center gap-2"><input type="checkbox" checked disabled /> In-app notification</label>
          <label className="flex items-center gap-2" title={setup.plan.email ? undefined : "Email alerts are not included in your plan"}>
            <input type="checkbox" checked={f.email} disabled={!setup.plan.email} onChange={(e) => set({ email: e.target.checked })} /> Email
            {!setup.plan.email && <span className="text-xs text-ink-400">(not in plan)</span>}
          </label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Rule is active</label>
        </div>
        {f.email && !setup.emailDelivery && <Alert tone="warning">Email delivery is not configured on this installation, so emails are only logged by the server for now.</Alert>}
        <p className="text-xs text-ink-400">Who is emailed: users who can see this camera and whose email setting covers this priority (Settings → Alert emails).</p>

        <div className="flex justify-end gap-2 border-t border-ink-700 pt-4">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy}>{busy ? "Saving…" : rule ? "Save rule" : "Add rule"}</Button>
        </div>
      </form>
    </Modal>
  );
}
