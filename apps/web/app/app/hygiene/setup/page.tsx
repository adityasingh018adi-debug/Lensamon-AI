"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Pencil, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, PageHeader, Select, Spinner } from "@/components/ui";
import { ShiftCard, type Shift } from "@/components/ShiftCard";
import { ALL_DAYS, DayPicker, daysText, limitText, parseTimes } from "@/components/hygiene";

type Cam = { id: string; name: string; branch: string; status: string; days: number[] | null; is_active: boolean | null; times: string[] | null };
type Item = { id: string; branch_id: string; branch: string; category: string; title: string; due_time: string; days: number[]; photo_required: boolean };
type Point = { id: string; branch_id: string; branch: string; name: string; kind: string; min_c: number | null; max_c: number | null; times: string[] };
type Place = { id: string; name: string; industry: string | null };
type Template = { id: string; label: string; description: string; items: string[]; points: string[]; cameraChecks: string[] };
type Setup = { branches: Place[]; templates: Template[]; shifts: Shift[]; canManageCompany: boolean; cameras: Cam[]; items: Item[]; points: Point[]; categories: Record<string, string>; pointKinds: Record<string, string>; photoRetentionDays: number; photosAvailable: boolean; starter: { items: number; points: number; photoTimes: string[] }; packs?: { id: string; label: string; description: string; items: string[]; points: string[] }[] };
type Dialog = { kind: "cameras" } | { kind: "camera"; row: Cam } | { kind: "item"; row: Item | null } | { kind: "point"; row: Point | null };

export default function HygieneSetupPage() {
  const { data: d, error, reload } = useApi<Setup>("/tenant/hygiene/setup");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [remove, setRemove] = useState<{ url: string; what: string } | null>(null);
  const [starter, setStarter] = useState("");
  const [packBranch, setPackBranch] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [replacing, setReplacing] = useState<{ branch: Place; template: Template } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!d) return error ? <Alert tone="critical">{error}</Alert> : <Spinner />;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setMsg(null); setNote(null);
    try { await fn(); await reload(); setRemove(null); setReplacing(null); } catch (e) { setMsg(errorMessage(e)); } finally { setBusy(false); }
  };
  const done = async () => { await reload(); setDialog(null); };
  const free = d.branches.filter((b) => !d.items.some((i) => i.branch_id === b.id) && !d.points.some((p) => p.branch_id === b.id));
  const place = d.branches.find((b) => b.id === starter) ?? free[0] ?? d.branches[0]!;
  return (
    <>
      <Link href="/app/hygiene" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-300 hover:text-strong"><ArrowLeft className="size-4" /> Kitchen hygiene</Link>
      <PageHeader title="Set up kitchen hygiene" description="Choose the tasks, temperature limits and photo times. Changes apply from now on; past days stay as they were." />
      {msg && !remove && !replacing && <div className="mb-4"><Alert tone="critical">{msg}</Alert></div>}
      <div className="space-y-4">
        {!d.branches.length && <Alert tone="warning">Add a branch first. <Link className="underline" href="/app/branches">Go to Branches</Link></Alert>}
        {d.branches.length > 0 && (
          <Card>
            <CardHeader title="What kind of place is this?" description="Start from a ready-made list for your business and change anything afterwards."
              action={d.branches.length > 1 ? <Select aria-label="Location for the template" className="w-auto" value={place.id} onChange={(e) => setStarter(e.target.value)}>{d.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select> : undefined} />
            <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 xl:grid-cols-4">{d.templates.map((t) => (
              <div key={t.id} className={`flex flex-col gap-3 rounded-lg border p-4 ${place.industry === t.id ? "border-accent-500" : "border-ink-600"}`}>
                <div><div className="flex items-center justify-between gap-2 text-sm font-semibold text-strong">{t.label}{place.industry === t.id && <Badge tone="good">In use</Badge>}</div><p className="mt-1 text-sm text-ink-300">{t.description}</p></div>
                <details className="text-xs text-ink-300"><summary className="cursor-pointer text-accent-300">See {t.items.length} tasks and {t.points.length} temperature points</summary>
                  <ul className="mt-2 list-disc space-y-1 pl-5">{[...t.items, ...t.points].map((x) => <li key={x}>{x}</li>)}</ul></details>
                <details className="text-xs text-ink-300"><summary className="cursor-pointer text-accent-300">Camera checks that fit</summary>
                  <ul className="mt-2 list-disc space-y-1 pl-5">{t.cameraChecks.map((x) => <li key={x}>{x}</li>)}</ul>
                  <p className="mt-2">Not switched on by the template. Set them for each camera in <Link href="/app/ai" className="underline">AI detection</Link>.</p></details>
                <Button variant="secondary" className="mt-auto self-start" disabled={busy} onClick={() => {
                  setMsg(null); setNote(null);
                  if (free.includes(place)) void run(() => api("/tenant/hygiene/starter", { method: "POST", body: { branchId: place.id, template: t.id } }));
                  else setReplacing({ branch: place, template: t });
                }}>{free.includes(place) ? "Use this list" : place.industry === t.id ? "Start again" : "Replace with this"}</Button>
              </div>))}</div>
            <p className="border-t border-ink-700 px-5 py-3 text-xs text-ink-400">Tasks, times and temperature limits are common values, not a legal checklist. Check them against your own food-safety plan.</p>
          </Card>
        )}

        {d.branches.length > 0 && !!d.packs?.length && (
          <Card>
            <CardHeader title="Add more ready-made lists" description="They are added to your list; nothing is removed. Change or delete any task afterwards to match your own rules."
              action={d.branches.length > 1 ? <Select aria-label="Branch for the new list" className="w-auto" value={packBranch || d.branches[0]!.id} onChange={(e) => setPackBranch(e.target.value)}>{d.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select> : undefined} />
            {note && <div className="px-5 pt-4"><Alert tone="good">{note}</Alert></div>}
            <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">{d.packs.map((p) => {
              const b = packBranch || d.branches[0]!.id;
              const left = p.items.filter((t) => !d.items.some((i) => i.branch_id === b && i.title.toLowerCase() === t.toLowerCase())).length
                + p.points.filter((t) => !d.points.some((i) => i.branch_id === b && i.name.toLowerCase() === t.toLowerCase())).length;
              return (
                <div key={p.id} className="flex flex-col gap-3 rounded-lg border border-ink-600 p-4">
                  <div><div className="text-sm font-semibold text-strong">{p.label}</div><p className="mt-1 text-sm text-ink-300">{p.description}</p></div>
                  <details className="text-xs text-ink-300"><summary className="cursor-pointer text-accent-300">See {p.items.length} tasks and {p.points.length} temperature points</summary>
                    <ul className="mt-2 list-disc space-y-1 pl-5">{[...p.items, ...p.points].map((t) => <li key={t}>{t}</li>)}</ul></details>
                  <Button variant="secondary" className="mt-auto self-start" disabled={busy || !left} onClick={() => void run(async () => {
                    const r = await api<{ items: number; points: number }>("/tenant/hygiene/packs", { method: "POST", body: { branchId: b, pack: p.id } });
                    setNote(`${p.label}: ${r.items} tasks and ${r.points} temperature points added.`);
                  })}>{!left ? "Added" : "Add this list"}</Button>
                </div>);
            })}</div>
          </Card>
        )}

        <Card>
          <CardHeader title="Checklist"
            action={d.branches.length ? <Button className="shrink-0 whitespace-nowrap" onClick={() => setDialog({ kind: "item", row: null })}><Plus className="size-4" /> Add task</Button> : undefined} />
          {!d.items.length ? <EmptyState title="No tasks yet" /> : (
            <ul className="divide-y divide-ink-700">{d.items.map((i) => (
              <Row key={i.id} title={i.title} sub={`${d.categories[i.category]} · ${i.branch}`} info={`By ${i.due_time} · ${daysText(i.days)}${i.photo_required ? " · photo needed" : ""}`}>
                <RowActions name={i.title} edit={() => setDialog({ kind: "item", row: i })} del={() => { setMsg(null); setRemove({ url: `/tenant/hygiene/checklist-items/${i.id}`, what: i.title }); }} />
              </Row>))}</ul>)}
        </Card>

        <Card>
          <CardHeader title="Temperature points" description="A reading outside the limit sends a message to your Client Admins." action={d.branches.length ? <Button className="shrink-0 whitespace-nowrap" onClick={() => setDialog({ kind: "point", row: null })}><Plus className="size-4" /> Add point</Button> : undefined} />
          {!d.points.length ? <EmptyState title="No temperature points yet" /> : (
            <ul className="divide-y divide-ink-700">{d.points.map((p) => (
              <Row key={p.id} title={p.name} sub={`${d.pointKinds[p.kind]} · ${p.branch}`} info={`${limitText(p.min_c, p.max_c)} · ${p.times.length ? `at ${p.times.join(", ")}` : "when needed"}`}>
                <RowActions name={p.name} edit={() => setDialog({ kind: "point", row: p })} del={() => { setMsg(null); setRemove({ url: `/tenant/hygiene/temperature-points/${p.id}`, what: p.name }); }} />
              </Row>))}</ul>)}
        </Card>

        {d.canManageCompany && <ShiftCard shifts={d.shifts} reload={reload} />}

        <Card>
          <CardHeader title="Camera photos" description={`Lensmon saves one photo from the camera at each time.`}
            action={d.cameras.length ? <Button className="shrink-0 whitespace-nowrap" onClick={() => setDialog({ kind: "cameras" })}>Set many cameras</Button> : undefined} />
          {d.canManageCompany && <div className="flex flex-wrap items-center gap-3 border-b border-ink-700 px-5 py-3 text-sm text-ink-200">
            <label htmlFor="keep">Delete photos after</label>
            <Select id="keep" className="w-auto" disabled={busy} value={d.photoRetentionDays} onChange={(e) => void run(() => api("/tenant/hygiene/settings", { method: "PUT", body: { photoDays: Number(e.target.value) } }))}>
              {[...new Set([1, 3, 7, 30, 90, d.photoRetentionDays])].sort((x, y) => x - y).map((n) => <option key={n} value={n}>{n === 1 ? "24 hours" : `${n} days`}</option>)}</Select>
            <span className="text-xs text-ink-400">Results, names and notes stay. Download the daily report first if you need the photos.</span>
          </div>}
          {!d.photosAvailable && <div className="p-5 pb-0"><Alert tone="warning">Live video is not enabled on this server, so photos cannot be taken.</Alert></div>}
          {!d.cameras.length ? <EmptyState title="No cameras yet" /> : (
            <ul className="divide-y divide-ink-700">{d.cameras.map((c) => (
              <Row key={c.id} title={c.name} sub={c.branch} info={c.times ? <>{c.times.join(", ")} · {daysText(c.days ?? [])} {!c.is_active && <Badge>Paused</Badge>}</> : "No photos"}>
                <Button variant="ghost" onClick={() => setDialog({ kind: "camera", row: c })}>{c.times ? "Change" : "Set times"}</Button>
              </Row>))}</ul>)}
        </Card>
        <Alert>Tell your staff that cameras take these photos and what they are used for. Staff who fill in the checks need the permission “Fill in kitchen hygiene” in <Link className="underline" href="/app/users">Users & access</Link>.</Alert>
      </div>

      {dialog?.kind === "camera" && <CameraDialog cam={dialog.row} suggested={d.starter.photoTimes} onClose={() => setDialog(null)} onSaved={done} />}
      {dialog?.kind === "item" && <ItemDialog d={d} row={dialog.row} onClose={() => setDialog(null)} onSaved={done} />}
      {dialog?.kind === "point" && <PointDialog d={d} row={dialog.row} onClose={() => setDialog(null)} onSaved={done} />}
      {dialog?.kind === "cameras" && <CamerasDialog d={d} onClose={() => setDialog(null)} onSaved={done} />}
      <Modal open={!!replacing} title={`Use the ${replacing?.template.label ?? ""} list?`} onClose={() => setReplacing(null)}>
        <div className="space-y-4">
          <p className="text-sm text-ink-200">All current tasks and temperature points of <strong className="text-strong">{replacing?.branch.name}</strong> are removed, with any changes you made, and the {replacing?.template.label} ones are added. Past records stay in your reports. Camera photo times do not change.</p>
          {msg && <Alert tone="critical">{msg}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setReplacing(null)}>Cancel</Button><Button disabled={busy} onClick={() => void run(() => api("/tenant/hygiene/starter", { method: "POST", body: { branchId: replacing!.branch.id, template: replacing!.template.id, replace: true } }))}>Replace list</Button></div>
        </div>
      </Modal>
      <Modal open={!!remove} title="Remove this?" onClose={() => setRemove(null)}>
        <p className="text-sm text-ink-200">“{remove?.what}” will not be asked for again. Past records stay in your reports.</p>
        {msg && <div className="mt-3"><Alert tone="critical">{msg}</Alert></div>}
        <div className="mt-5 flex justify-end gap-2"><Button variant="ghost" onClick={() => setRemove(null)}>Cancel</Button><Button variant="danger" disabled={busy} onClick={() => void run(() => api(remove!.url, { method: "DELETE" }))}>Remove</Button></div>
      </Modal>
    </>
  );
}

const Row = ({ title, sub, info, children }: { title: string; sub: string; info: React.ReactNode; children: React.ReactNode }) => (
  <li className="flex items-center gap-3 px-5 py-3">
    <div className="grid grid-cols-1 min-w-0 flex-1 gap-x-4 gap-y-1 sm:grid-cols-2 sm:items-center">
      <div className="min-w-0"><div className="text-sm text-ink-100">{title}</div><div className="text-xs text-ink-400">{sub}</div></div>
      <div className="text-sm tabular-nums text-ink-300">{info}</div>
    </div>
    <div className="shrink-0">{children}</div>
  </li>
);
const RowActions = ({ name, edit, del }: { name: string; edit: () => void; del: () => void }) => (
  <div className="flex justify-end gap-1">
    <Button variant="ghost" aria-label={`Change ${name}`} onClick={edit}><Pencil className="size-4" /></Button>
    <Button variant="ghost" aria-label={`Remove ${name}`} onClick={del}><Trash2 className="size-4" /></Button>
  </div>
);

type P = { onClose: () => void; onSaved: () => Promise<void> };
function Form({ title, onClose, onSaved, submit, children, extra }: P & { title: string; submit: () => Promise<unknown>; children: React.ReactNode; extra?: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal open title={title} onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try { await submit(); await onSaved(); } catch (x) { setErr(x instanceof Error && x.constructor === Error ? x.message : errorMessage(x)); setBusy(false); }
      }}>
        {children}
        {err && <Alert tone="critical">{err}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">{extra}<Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={busy}>{busy ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}
const need = (times: string) => { const t = parseTimes(times); if (!t) throw new Error("Write times like 09:00, 13:30 (24-hour clock)."); return t; };

function CamerasDialog({ d, ...p }: P & { d: Setup }) {
  const [ids, setIds] = useState<string[]>([]);
  const [times, setTimes] = useState(d.starter.photoTimes.join(", "));
  const [days, setDays] = useState(ALL_DAYS);
  const n = parseTimes(times)?.length ?? 0;
  const all = ids.length === d.cameras.length;
  return (
    <Form {...p} title="Photo times for many cameras" submit={async () => {
      if (!ids.length) throw new Error("Tick at least one camera.");
      await api("/tenant/hygiene/schedules", { method: "PUT", body: { cameraIds: ids, times: need(times), days } });
    }}>
      <Field label="Photo times" hint="Up to 12, separated by commas, 24-hour clock."><Input required value={times} onChange={(e) => setTimes(e.target.value)} /></Field>
      <DayPicker value={days} onChange={setDays} />
      <div>
        <div className="mb-1 flex items-center justify-between text-sm text-ink-200"><span>Kitchen cameras</span>
          <button type="button" className="text-xs text-accent-300 hover:underline" onClick={() => setIds(all ? [] : d.cameras.map((c) => c.id))}>{all ? "Untick all" : "Tick all"}</button></div>
        <div className="max-h-52 divide-y divide-ink-700/60 overflow-y-auto rounded-lg border border-ink-600">
          {d.cameras.map((c) => (
            <label key={c.id} className="flex items-center gap-3 px-3 py-2.5 text-sm text-ink-100">
              <input type="checkbox" checked={ids.includes(c.id)} onChange={(e) => setIds(e.target.checked ? [...ids, c.id] : ids.filter((x) => x !== c.id))} />
              <span className="min-w-0 flex-1 truncate">{c.name}</span><span className="text-xs text-ink-400">{c.times ? `${c.times.length} a day now` : "No photos"}</span>
            </label>))}
        </div>
      </div>
      {ids.length > 0 && n > 0 && <p className="text-sm text-ink-300">{ids.length * n} photos a day for your team to check. This replaces the times of the ticked cameras.</p>}
    </Form>
  );
}

function CameraDialog({ cam, suggested, ...p }: P & { cam: Cam; suggested: string[] }) {
  const [times, setTimes] = useState((cam.times ?? suggested).join(", "));
  const [days, setDays] = useState(cam.days ?? ALL_DAYS);
  const [active, setActive] = useState(cam.is_active ?? true);
  return (
    <Form {...p} title={`Photos from ${cam.name}`} submit={async () => { await api(`/tenant/hygiene/schedules/${cam.id}`, { method: "PUT", body: { times: need(times), days, isActive: active } }); }}
      extra={cam.times ? <Button type="button" variant="danger" onClick={() => void api(`/tenant/hygiene/schedules/${cam.id}`, { method: "DELETE" }).then(p.onSaved)}>Stop photos</Button> : undefined}>
      <Field label="Photo times" hint="Up to 12, separated by commas, 24-hour clock. Choose times when people are working."><Input required value={times} onChange={(e) => setTimes(e.target.value)} /></Field>
      <DayPicker value={days} onChange={setDays} />
      <label className="flex items-center gap-2 text-sm text-ink-200"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Take photos at these times</label>
    </Form>
  );
}

function ItemDialog({ d, row, ...p }: P & { d: Setup; row: Item | null }) {
  const [f, setF] = useState({ branchId: row?.branch_id ?? d.branches[0]!.id, category: row?.category ?? "cleaning", title: row?.title ?? "", dueTime: row?.due_time ?? "10:00", days: row?.days ?? ALL_DAYS, photoRequired: row?.photo_required ?? false });
  return (
    <Form {...p} title={row ? "Change task" : "Add task"} submit={() => api(`/tenant/hygiene/checklist-items${row ? `/${row.id}` : ""}`, { method: row ? "PUT" : "POST", body: f })}>
      <Field label="Task"><Input required minLength={2} maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="For example: Sinks cleaned" /></Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Type"><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(d.categories).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Do it by"><Input type="time" required value={f.dueTime} onChange={(e) => setF({ ...f, dueTime: e.target.value })} /></Field>
      </div>
      <Branch d={d} value={f.branchId} onChange={(branchId) => setF({ ...f, branchId })} />
      <DayPicker value={f.days} onChange={(days) => setF({ ...f, days })} />
      <label className="flex items-center gap-2 text-sm text-ink-200"><input type="checkbox" checked={f.photoRequired} onChange={(e) => setF({ ...f, photoRequired: e.target.checked })} /> Staff must add a photo</label>
    </Form>
  );
}

function PointDialog({ d, row, ...p }: P & { d: Setup; row: Point | null }) {
  const [f, setF] = useState({ branchId: row?.branch_id ?? d.branches[0]!.id, name: row?.name ?? "", kind: row?.kind ?? "fridge", min: row?.min_c?.toString() ?? "", max: row?.max_c?.toString() ?? "", times: (row?.times ?? ["09:00", "13:00", "18:00", "22:00"]).join(", ") });
  const n = (s: string) => (s.trim() === "" ? null : Number(s));
  return (
    <Form {...p} title={row ? "Change temperature point" : "Add temperature point"} submit={async () => {
      if (n(f.min) === null && n(f.max) === null) throw new Error("Set a lowest or a highest temperature.");
      await api(`/tenant/hygiene/temperature-points${row ? `/${row.id}` : ""}`, { method: row ? "PUT" : "POST", body: { branchId: f.branchId, name: f.name, kind: f.kind, minC: n(f.min), maxC: n(f.max), times: need(f.times) } });
    }}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Name"><Input required minLength={2} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="For example: Fridge 1" /></Field>
        <Field label="Type"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(d.pointKinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Lowest allowed (°C)" hint="Leave empty if there is none"><Input type="number" step="0.1" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></Field>
        <Field label="Highest allowed (°C)" hint="Leave empty if there is none"><Input type="number" step="0.1" value={f.max} onChange={(e) => setF({ ...f, max: e.target.value })} /></Field>
      </div>
      <Branch d={d} value={f.branchId} onChange={(branchId) => setF({ ...f, branchId })} />
      <Field label="Times to record" hint="Separated by commas, 24-hour clock. Leave empty to record only when needed."><Input value={f.times} onChange={(e) => setF({ ...f, times: e.target.value })} /></Field>
    </Form>
  );
}

function Branch({ d, value, onChange }: { d: Setup; value: string; onChange: (id: string) => void }) {
  if (d.branches.length < 2) return null;
  return <Field label="Branch"><Select value={value} onChange={(e) => onChange(e.target.value)}>{d.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>;
}
