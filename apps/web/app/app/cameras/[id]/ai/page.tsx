"use client";
import Link from "next/link";
import { use, useState } from "react";
import { ArrowLeft, Pencil, Plus, Trash2, Undo2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { relative } from "@/lib/format";
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, PageHeader, Select, Spinner } from "@/components/ui";
import { LivePlayer, NoVideo } from "@/components/camera";
import { AiBoxes, useLiveAi } from "@/components/live-ai";
import { AiStatusBadge, CameraFrame, PriorityBadge, TYPE_LABEL, ZoneOverlay, type Point, type ZoneShape } from "@/components/ai";
import type { Camera, Meta } from "../../types";
import { RuleEditor, type Rule, type RuleType } from "./RuleEditor";

export type Zone = { id: string; name: string; kind: "include" | "exclude"; polygon: Point[]; reference_at?: string | null };
export type AiSetup = {
  camera: { id: string; name: string; ai_enabled: boolean; ai_status: string; ai_status_message: string | null; ai_last_seen_at: string | null; ai_fps: number | null; has_sub: boolean };
  plan: { active: boolean; status: string | null; types: string[]; email: boolean };
  zones: Zone[]; rules: Rule[]; aiAvailable: boolean; emailDelivery: boolean; ruleTypes: RuleType[];
};

/** One-step set-ups: draw the area, and the zone, rule and (for area checks) approved photo are made together. */
const PRESETS = {
  danger: { label: "Danger zone", zone: "Danger zone", rule: "Person in danger zone", type: "intrusion", params: {}, priority: "high",
    help: "Alert when a person steps into it. Draw it on the floor: AI looks at where the feet are." },
  items: { label: "Keep machine clear", zone: "Machine", rule: "Item left on machine", type: "area_check", params: { mode: "items", minChangedPct: 10 }, priority: "high",
    help: "Alert when something is left there. Draw it around the machine top only." },
  clean: { label: "Cleanliness check", zone: "Table", rule: "Area needs cleaning", type: "area_check", params: { mode: "clean", minChangedPct: 10 }, priority: "medium",
    help: "Alert when it does not look like its clean photo. Draw it around the table or floor to check." },
} as const;
type Preset = keyof typeof PRESETS;
type Draft = { id?: string; name: string; kind: "include" | "exclude"; points: Point[]; preset?: Preset };

export default function CameraAiPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const setup = useApi<AiSetup>(`/tenant/cameras/${id}/ai`);
  const cam = useApi<{ camera: Camera }>(`/tenant/cameras/${id}`);
  const meta = useApi<Meta>("/tenant/cameras/meta");
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [editing, setEditing] = useState<Rule | "new" | null>(null);

  const liveAi = useLiveAi([id], !draft)[id];
  const [photo, setPhoto] = useState<{ name: string; url: string } | null>(null);

  if (setup.error) return <Alert tone="critical">{setup.error}</Alert>;
  if (!setup.data || !cam.data) return <Spinner />;
  const s = setup.data;
  const c = s.camera;
  const live = meta.data?.liveVideoAvailable ?? true;

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg({ tone: "good", text: ok }); await setup.reload(); return true; }
    catch (e) { setMsg({ tone: "critical", text: errorMessage(e) }); return false; }
    finally { setBusy(false); }
  };

  const takePhoto = (zoneId: string) => run(() => api(`/tenant/zones/${zoneId}/reference`, { method: "POST" }), "Photo approved. The area is compared with it from now on; the first result takes about 2 minutes.");
  const savePreset = async (d: Draft, p: (typeof PRESETS)[Preset]) => {
    setBusy(true); setMsg(null);
    let made = false;
    try {
      const { zone } = await api<{ zone: Zone }>(`/tenant/cameras/${id}/zones`, { method: "POST", body: { name: d.name.trim(), kind: "include", polygon: d.points } });
      made = true;
      setDraft(null);
      const def = s.ruleTypes.find((t) => t.type === p.type)?.defaults ?? {};
      await api(`/tenant/cameras/${id}/rules`, { method: "POST", body: { name: `${p.rule}: ${d.name.trim()}`.slice(0, 120), detectionType: p.type, zoneId: zone.id, params: p.params,
        minDurationSec: def.minDurationSec ?? 0, cooldownSec: def.cooldownSec ?? 300, priority: p.priority } });
      if (!c.ai_enabled && s.aiAvailable) await api(`/tenant/cameras/${id}/ai`, { method: "PUT", body: { enabled: true } });
      if (p.type === "area_check") await api(`/tenant/zones/${zone.id}/reference`, { method: "POST" });
      setMsg({ tone: "good", text: p.type === "area_check" ? "Saved, and its photo was taken. Look at the photo below: it must show the area clear and clean. The first result takes about 2 minutes." : "Danger zone saved. It starts within about a minute." });
    } catch (e) { setMsg({ tone: "critical", text: made && p.type === "area_check" ? `The area was saved, but it is not being checked yet: ${errorMessage(e)} Finish it in the Zones list below.` : errorMessage(e) }); }
    finally { setBusy(false); await setup.reload(); }
  };

  const saveZone = async () => {
    if (!draft) return;
    if (draft.preset && !draft.id) return savePreset(draft, PRESETS[draft.preset]);
    const body = { name: draft.name.trim(), kind: draft.kind, polygon: draft.points };
    const ok = await run(() => draft.id ? api(`/tenant/zones/${draft.id}`, { method: "PATCH", body }) : api(`/tenant/cameras/${id}/zones`, { method: "POST", body }),
      draft.id ? "Zone updated." : "Zone saved.");
    if (ok) setDraft(null);
  };

  const shownZones: ZoneShape[] = s.zones.filter((z) => z.id !== draft?.id);
  const zoneName = (zid: string | null) => s.zones.find((z) => z.id === zid)?.name;

  return (
    <>
      <Link href={`/app/cameras/${id}`} className="mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-white"><ArrowLeft className="size-3.5" /> {c.name}</Link>
      <PageHeader title={`AI analysis · ${c.name}`} description="Zones are drawn on the live picture. Rules decide what raises an alert."
        actions={<AiStatusBadge enabled={c.ai_enabled} status={c.ai_status} message={c.ai_status_message} />} />

      <div className="mb-4 space-y-3">
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {!s.aiAvailable && <Alert tone="warning">AI analysis is not set up on this installation yet, so it cannot be turned on. You can still draw zones and prepare rules.</Alert>}
        {!c.ai_enabled && s.aiAvailable && s.plan.active && s.plan.types.length > 0 && s.rules.some((r) => r.is_enabled) &&
          <Alert tone="warning"><strong>Your rules are not working yet.</strong> AI analysis is off for this camera, so no alerts will come. Press &ldquo;Turn on AI analysis&rdquo; below.</Alert>}
        {!s.plan.active && <Alert tone="warning">Your subscription is {s.plan.status ?? "missing"}. AI analysis needs an active subscription.</Alert>}
        {s.plan.active && !s.plan.types.length && <Alert tone="warning">Your plan does not include AI analysis. <Link href="/app/subscription" className="underline">See plans</Link>.</Alert>}
      </div>

      <Card className="mb-4 flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="text-sm">
          <div className="font-medium text-white">{c.ai_enabled ? "AI analysis is on" : "AI analysis is off"}</div>
          <div className="mt-0.5 text-xs text-ink-300">
            {!c.ai_enabled ? "When on, the AI service checks this camera continuously and applies the rules below."
              : c.ai_status === "error" ? `Problem: ${c.ai_status_message ?? "analysis error"}`
              : c.ai_status === "pending" ? "Waiting for the AI service to pick this camera up (up to a minute)."
              : `Last analysed ${relative(c.ai_last_seen_at)}${c.ai_fps ? ` at ${c.ai_fps} frames/s` : ""}.`}
            {c.ai_enabled && !s.rules.some((r) => r.is_enabled) && " No active rules yet, so nothing is analysed."}
          </div>
        </div>
        <Button variant={c.ai_enabled ? "secondary" : "primary"} disabled={busy || (!c.ai_enabled && (!s.aiAvailable || !s.plan.types.length))}
          onClick={() => run(() => api(`/tenant/cameras/${id}/ai`, { method: "PUT", body: { enabled: !c.ai_enabled } }), c.ai_enabled ? "AI analysis turned off." : "AI analysis turned on.")}>
          {c.ai_enabled ? "Turn off" : "Turn on AI analysis"}
        </Button>
      </Card>

      {!draft && (
        <Card className="mb-4">
          <CardHeader title="Quick set-up" description="Choose one, then draw the area on the picture." />
          <div className="grid gap-3 p-5 sm:grid-cols-3">
            {(Object.keys(PRESETS) as Preset[]).map((k) => {
              const p = PRESETS[k], ok = s.plan.types.includes(p.type) && s.zones.length < 20 && s.rules.length < 20;
              return (
                <button key={k} disabled={!ok} onClick={() => { setMsg(null); setDraft({ name: p.zone, kind: "include", points: [], preset: k }); document.getElementById("draw-area")?.scrollIntoView({ behavior: "smooth", block: "start" }); }}
                  className="rounded-lg border border-ink-600 p-3 text-left hover:border-accent-400 disabled:opacity-50">
                  <span className="block text-sm font-semibold text-white">{p.label}</span>
                  <span className="mt-1 block text-xs text-ink-300">{s.plan.types.includes(p.type) ? p.help : "Not in your plan."}</span>
                </button>
              );
            })}
          </div>
          <p className="border-t border-ink-700 px-5 py-3 text-xs text-ink-400">The two area checks compare the picture with a photo you approve. They tell you something looks different, not what it is. Try them for a few days before you rely on them.</p>
        </Card>
      )}

      <div id="draw-area" className="grid scroll-mt-20 gap-4 lg:grid-cols-3">
        <Card className="self-start overflow-hidden lg:col-span-2">
          <CameraFrame resolution={cam.data.camera.resolution}>
            {live ? <LivePlayer cameraId={id} stream="sub" className="absolute inset-0" overlay={(size) => <AiBoxes ai={liveAi} size={size} />} /> : <NoVideo>Live video is not enabled, so zones are drawn on a blank frame.</NoVideo>}
            <ZoneOverlay zones={draft ? shownZones : shownZones.filter((z) => z.id === hover || !liveAi?.zones.length || z.kind === "exclude")} highlight={hover} draft={draft?.points ?? null}
              onAddPoint={draft && draft.points.length < 32 ? (p) => setDraft({ ...draft, points: [...draft.points, p] }) : undefined} />
          </CameraFrame>
          {draft ? (
            <div className="space-y-3 border-t border-ink-700 px-4 py-3">
              {draft.preset && <p className="text-sm text-ink-100"><strong>{PRESETS[draft.preset].label}.</strong> {PRESETS[draft.preset].help}{PRESETS[draft.preset].type === "area_check" ? " When you press Save, a photo is taken: the area must be clear, clean and with nobody in it." : ""}</p>}
              <p className="text-xs text-ink-300">Click on the picture to place the corners of the area ({draft.points.length} placed; at least 3). The zone closes automatically.</p>
              <div className="grid gap-3 sm:grid-cols-[1fr,auto]">
                <Field label="Zone name"><Input value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Loading bay" /></Field>
                {!draft.preset && <Field label="Type">
                  <Select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Draft["kind"] })}>
                    <option value="include">Watch this area</option>
                    <option value="exclude">Ignore this area</option>
                  </Select>
                </Field>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy || draft.points.length < 3 || !draft.name.trim()} onClick={saveZone}>{busy ? "Saving…" : draft.preset && PRESETS[draft.preset].type === "area_check" ? "Save and take photo" : "Save zone"}</Button>
                <Button variant="secondary" disabled={!draft.points.length} onClick={() => setDraft({ ...draft, points: draft.points.slice(0, -1) })}><Undo2 className="size-4" /> Undo point</Button>
                <Button variant="ghost" disabled={!draft.points.length} onClick={() => setDraft({ ...draft, points: [] })}>Clear</Button>
                <Button variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 border-t border-ink-700 px-4 py-2.5 text-xs text-ink-300">
              <span>Blue: watched zones · Grey dashed: ignored areas (no alerts from there, for any rule).</span>
              <Button variant="secondary" className="shrink-0 whitespace-nowrap" disabled={s.zones.length >= 20} onClick={() => setDraft({ name: "", kind: "include", points: [] })}><Plus className="size-4" /> Draw zone</Button>
            </div>
          )}
        </Card>

        <Card className="self-start">
          <CardHeader title="Zones" description={`${s.zones.length} of 20`} />
          {s.zones.length === 0 ? <p className="px-5 py-6 text-sm text-ink-400">No zones. Rules then watch the whole picture. Intrusion rules need a zone.</p> : (
            <ul className="divide-y divide-ink-700/60">
              {s.zones.map((z) => (
                <li key={z.id} className="flex items-center gap-2 px-5 py-2.5" onMouseEnter={() => setHover(z.id)} onMouseLeave={() => setHover(null)}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-ink-100">{z.name}</div>
                    <div className="text-xs text-ink-400">{z.kind === "exclude" ? "Ignored area" : "Watched zone"} · {z.polygon.length} corners</div>
                    {s.rules.some((r) => r.zone_id === z.id && r.detection_type === "area_check") && (
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                        {z.reference_at ? <button className="text-accent-300 underline-offset-2 hover:underline" onClick={() => setPhoto({ name: z.name, url: `/api/tenant/zones/${z.id}/reference?v=${encodeURIComponent(z.reference_at!)}` })}>See approved photo</button>
                          : <span className="text-warning">No approved photo yet</span>}
                        <button disabled={busy} className="text-accent-300 underline-offset-2 hover:underline disabled:opacity-50" onClick={() => void takePhoto(z.id)}>{z.reference_at ? "Take again" : "Take photo now"}</button>
                      </div>
                    )}
                  </div>
                  <button className="rounded p-1.5 text-ink-300 hover:bg-ink-750 hover:text-white" aria-label={`Redraw ${z.name}`} title="Redraw"
                    onClick={() => setDraft({ id: z.id, name: z.name, kind: z.kind, points: z.polygon })}><Pencil className="size-4" /></button>
                  <button className="rounded p-1.5 text-ink-300 hover:bg-ink-750 hover:text-critical" aria-label={`Delete ${z.name}`} title="Delete"
                    onClick={() => { if (confirm(`Delete zone "${z.name}"?`)) void run(() => api(`/tenant/zones/${z.id}`, { method: "DELETE" }), "Zone deleted."); }}><Trash2 className="size-4" /></button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader title="Alert rules" description="Each rule raises an alert when its condition holds. Repeat detections are grouped into one alert."
          action={<Button className="shrink-0 whitespace-nowrap" disabled={s.rules.length >= 20 || !s.ruleTypes.some((t) => t.allowed)} onClick={() => setEditing("new")}><Plus className="size-4" /> Add rule</Button>} />
        {s.rules.length === 0 ? (
          <EmptyState title="No rules yet">Add a rule such as &ldquo;Intrusion in the loading bay after 10 pm&rdquo; or &ldquo;Camera tampering&rdquo;.</EmptyState>
        ) : (
          <ul className="divide-y divide-ink-700/60">
            {s.rules.map((r) => {
              const inPlan = s.plan.types.includes(r.detection_type);
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink-100">{r.name}</span>
                      <PriorityBadge priority={r.priority} />
                      {!r.is_enabled && <Badge>Paused</Badge>}
                      {!inPlan && <Badge tone="warning">Not in plan</Badge>}
                    </div>
                    <div className="mt-0.5 text-xs text-ink-400">
                      {[TYPE_LABEL[r.detection_type], r.zone_id ? `in ${zoneName(r.zone_id) ?? "zone"}` : "whole picture",
                        r.detection_type === "loitering" ? `after ${r.params.dwellSec ?? 60}s` : r.min_duration_sec ? `for ${r.min_duration_sec}s` : null, r.detection_type === "area_check" ? `when ${r.params.minChangedPct ?? 10}% looks different` : null,
                        r.schedule ? "on a schedule" : "always", r.notify_channels.includes("email") ? "app + email" : "in app"].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-ink-300">
                    <input type="checkbox" checked={r.is_enabled} disabled={busy}
                      onChange={(e) => run(() => api(`/tenant/rules/${r.id}`, { method: "PATCH", body: { isEnabled: e.target.checked } }))} /> Active
                  </label>
                  <Button variant="ghost" aria-label={`Edit rule ${r.name}`} onClick={() => setEditing(r)}><Pencil className="size-4" /> Edit</Button>
                  <Button variant="ghost" aria-label={`Delete rule ${r.name}`} title="Delete rule" onClick={() => { if (confirm(`Delete rule "${r.name}"? Its past alerts are kept.`)) void run(() => api(`/tenant/rules/${r.id}`, { method: "DELETE" }), "Rule deleted."); }}>
                    <Trash2 className="size-4" /></Button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {photo && (
        <Modal open title={`Approved photo · ${photo.name}`} onClose={() => setPhoto(null)} width="max-w-3xl">
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.url} alt={`How ${photo.name} should look`} className="w-full rounded" />
            <ZoneOverlay zones={s.zones.filter((z) => z.name === photo.name)} />
          </div>
          <p className="mt-3 text-xs text-ink-300">The marked area must be clear and clean here. If not, clean it and press &ldquo;Take again&rdquo;.</p>
        </Modal>
      )}

      {editing && <RuleEditor cameraId={id} setup={s} rule={editing === "new" ? null : editing} onClose={() => setEditing(null)}
        onSaved={(text) => { setEditing(null); setMsg({ tone: "good", text }); void setup.reload(); }} />}
    </>
  );
}
