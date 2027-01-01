"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Camera, Check, ClipboardCheck, FileDown, GraduationCap, ImageOff, Settings2, Thermometer, TriangleAlert } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { Alert, Badge, Button, ButtonLink, Card, CardHeader, EmptyState, Field, Input, Modal, PageHeader, Select, Spinner, Stat, Table, Td, Textarea, Th, cx } from "@/components/ui";
import { TaskForm, type TaskDraft } from "@/components/tasks";
import { limitText, photoToJpeg } from "@/components/hygiene";

type Photo = { id: string; camera: string; branch: string; source: "scheduled" | "manual"; due_at: string; status: "pending" | "captured" | "failed"; error: string | null;
  captured_at: string | null; stream: string | null; review: "ok" | "problem" | null; problems: string[]; note: string | null; reviewed_by: string | null; has_image: boolean };
type Task = { id: string; branch: string; category: string; title: string; due: string; photo_required: boolean; entry_id: string | null; note: string | null;
  done_at: string | null; done_by: string | null; has_photo: boolean; late: boolean | null; status: "done" | "problem" | "missed" | "pending" };
type Temp = { point_id: string; log_id: string | null; name: string; branch: string; slot: string | null; min_c: number | null; max_c: number | null; value_c: number | null; note: string | null;
  recorded_at: string | null; recorded_by: string | null; late: boolean | null; status: "ok" | "breach" | "missed" | "pending" };
type Point = { id: string; name: string; branch_id: string; min_c: number | null; max_c: number | null };
type Day = {
  day: string; today: string; photos: Photo[]; checklist: Task[]; temperatures: Temp[]; points: Point[]; problems: Record<string, string>;
  summary: { photos: { taken: number; failed: number; pending: number; ok: number; problem: number; unreviewed: number };
    checklist: { total: number; done: number; problem: number; missed: number; pending: number }; temperatures: { readings: number; breach: number; missed: number; pending: number } };
  cameras: { id: string; name: string; branch_id: string; status: string }[]; branches: { id: string; name: string }[];
  isSetUp: boolean; photoCameras: number; photoRetentionDays: number; photosAvailable: boolean; canRecord: boolean; canManage: boolean; canTeach: boolean;
};
const CATEGORY: Record<string, string> = { opening: "Opening", cleaning: "Cleaning", closing: "Closing", pest_control: "Pest control", waste: "Waste", receiving: "Receiving and storage", food_safety: "Food safety", guest_areas: "Guest areas", rooms: "Rooms", safety: "Safety" };
const clock = (d: string | null) => (d ? new Date(d).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }) : "");
const TABS = [{ key: "checklist", label: "Checklist" }, { key: "temperatures", label: "Temperatures" }, { key: "photos", label: "Photo checks" }] as const;

function Status({ s }: { s: Task["status"] | Temp["status"] }) {
  const m = { done: ["good", "Done"], ok: ["good", "In limit"], problem: ["critical", "Problem"], breach: ["critical", "Outside limit"], missed: ["warning", "Missed"], pending: ["neutral", "Not done yet"] } as const;
  return <Badge tone={m[s][0]} dot>{m[s][1]}</Badge>;
}

export default function HygienePage() {
  const [day, setDay] = useState("");
  const [branch, setBranch] = useState("");
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("checklist");
  const [task, setTask] = useState<Task | null>(null);
  const [reading, setReading] = useState<{ pointId: string } | null>(null);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [asking, setAsking] = useState(false);
  const [fix, setFix] = useState<TaskDraft | null>(null);
  const [batch, setBatch] = useState<{ ids: string[]; error?: string; busy?: boolean } | null>(null);
  const q = new URLSearchParams({ ...(day && { day }), ...(branch && { branchId: branch }) }).toString();
  const { data: d, error, reload } = useApi<Day>(`/tenant/hygiene/day${q ? `?${q}` : ""}`);
  const waiting = !!d?.photos.some((p) => p.status === "pending");
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") void reload(); }, waiting ? 5000 : 60_000);
    return () => clearInterval(t);
  }, [waiting, reload]);

  if (!d) return error ? <Alert tone="critical">{error}</Alert> : <Spinner />;
  const isToday = d.day === d.today;
  const mine = d.photos.filter((p) => batch?.ids.includes(p.id));
  const left = (batch?.ids.length ?? 0) - mine.filter((p) => p.status !== "pending").length;
  const missing = mine.filter((p) => p.status === "failed").length;
  async function takeAll() {
    setTab("photos"); setBatch({ ids: [], busy: true });
    try {
      const r = await api<{ ids: string[] }>("/tenant/hygiene/photos/all", { method: "POST", body: { branchId: branch || null } });
      await reload(); setBatch({ ids: r.ids });
    } catch (e) { setBatch({ ids: [], error: errorMessage(e) }); }
  }
  const s = d.summary;
  const report = (f: string) => `/api/tenant/hygiene/report?format=${f}&day=${d.day}${branch ? `&branchId=${branch}` : ""}`;
  return (
    <>
      <PageHeader title="Food safety" description="Daily checklist, temperatures and camera photos. Your team marks every result; this section does not use AI."
        actions={<div className="flex flex-wrap gap-2">
          {d.canRecord && isToday && d.photosAvailable && d.photoCameras > 0 && <Button className="whitespace-nowrap" disabled={batch?.busy || left > 0} onClick={() => void takeAll()}><Camera className="size-4" /> {left > 0 ? `Taking photos, ${left} left` : `Photos from all ${d.photoCameras} cameras`}</Button>}
          <a href={report("pdf")} download className="inline-flex h-10 items-center whitespace-nowrap gap-2 rounded-lg border border-ink-600 bg-ink-800 px-4 text-sm font-medium text-ink-100 hover:border-ink-400"><FileDown className="size-4" /> Daily report (PDF)</a>
          {d.canTeach && <ButtonLink className="whitespace-nowrap" variant="secondary" href="/app/hygiene/teach"><GraduationCap className="size-4" /> Teach AI</ButtonLink>}
          {d.canManage && <ButtonLink className="whitespace-nowrap" variant="secondary" href="/app/hygiene/setup"><Settings2 className="size-4" /> Set up</ButtonLink>}
        </div>} />
      {error && <div className="mb-4"><Alert tone="critical">{error}</Alert></div>}
      {batch?.error && <div className="mb-4"><Alert tone="critical">{batch.error}</Alert></div>}
      {isToday && !!batch?.ids.length && <div className="mb-4" aria-live="polite"><Alert tone={left ? "neutral" : missing ? "warning" : "good"}>
        {left ? `Taking photos: ${batch.ids.length - left} of ${batch.ids.length} finished. This can take a few minutes. You can leave this page.`
          : `Finished: ${batch.ids.length - missing} photo${batch.ids.length - missing === 1 ? "" : "s"} taken${missing ? `, ${missing} camera${missing === 1 ? " was" : "s were"} not sending video` : ""}. Now look at each one and mark it.`}</Alert></div>}
      <div className="mb-5 grid gap-3 sm:flex sm:items-end">
        <Field label="Day"><Input type="date" max={d.today} value={day || d.day} onChange={(e) => setDay(e.target.value === d.today ? "" : e.target.value)} /></Field>
        {d.branches.length > 1 && <Field label="Branch"><Select value={branch} onChange={(e) => setBranch(e.target.value)}><option value="">All branches</option>{d.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>}
        <a className="pb-2 text-sm text-accent-300 hover:underline" href={report("xlsx")} download>Download as Excel</a>
      </div>

      {!d.isSetUp && !d.photos.length && (
        <div className="mb-5"><Card><EmptyState icon={<ClipboardCheck className="size-8" />} title="Kitchen hygiene is not set up yet"
          action={d.canManage ? <ButtonLink href="/app/hygiene/setup">Set up now</ButtonLink> : undefined}>
          {d.canManage ? "Add a ready-made checklist and temperature points, then choose which cameras take photos." : "Ask your Client Admin to set up the checklist, temperatures and photo times."}
        </EmptyState></Card></div>
      )}

      <div className="mb-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Checklist done" value={`${s.checklist.done} / ${s.checklist.total}`} sub={s.checklist.pending ? `${s.checklist.pending} not done yet` : "All tasks due so far"} />
        <Stat label="Problems" value={s.checklist.problem + s.temperatures.breach + s.photos.problem} sub="Checklist, temperature, photos" tone={s.checklist.problem + s.temperatures.breach + s.photos.problem ? "critical" : undefined} />
        <Stat label="Missed" value={s.checklist.missed + s.temperatures.missed + s.photos.failed} sub="More than 30 minutes late, or no photo" tone={s.checklist.missed + s.temperatures.missed + s.photos.failed ? "warning" : undefined} />
        <Stat label="Photos to check" value={s.photos.unreviewed} sub={`${s.photos.taken} taken`} tone={s.photos.unreviewed ? "warning" : undefined} />
      </div>

      <div className="mb-4 flex flex-wrap gap-1" role="tablist">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
            className={cx("rounded-lg px-3 py-2 text-sm", tab === t.key ? "bg-ink-750 text-strong" : "text-ink-300 hover:text-strong")}>{t.label}</button>
        ))}
      </div>

      {tab === "checklist" && (
        <Card>
          <CardHeader title="Checklist" description={isToday ? "Each task records who did it and when." : undefined} />
          {!d.checklist.length ? <EmptyState icon={<ClipboardCheck className="size-8" />} title="No tasks for this day" /> : (
            <ul className="divide-y divide-ink-700">
              {d.checklist.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                  <span className="w-12 shrink-0 text-sm tabular-nums text-ink-300">{x.due}</span>
                  <div className="min-w-[12rem] flex-1">
                    <div className="text-sm text-ink-100">{x.title}</div>
                    <div className="text-xs text-ink-400">{CATEGORY[x.category]} · {x.branch}{x.photo_required && !x.entry_id ? " · photo needed" : ""}
                      {x.done_at && <> · {x.done_by ?? "Former user"} at {clock(x.done_at)}{x.late ? " (late)" : ""}</>}</div>
                    {x.note && <div className="mt-1 text-xs text-ink-200">Note: {x.note}</div>}
                  </div>
                  {x.has_photo && x.entry_id && <a className="text-xs text-accent-300 hover:underline" target="_blank" href={`/api/tenant/hygiene/checklist-entries/${x.entry_id}/image`}>View photo</a>}
                  <Status s={x.status} />
                  {d.canRecord && x.status === "problem" && x.entry_id && <Button variant="secondary" onClick={() => setFix({ source: "checklist", sourceId: x.entry_id!, title: x.title, details: x.note ?? "" })}>Fix it</Button>}
                  {d.canRecord && isToday && <Button variant={x.entry_id ? "ghost" : "secondary"} onClick={() => setTask(x)}>{x.entry_id ? "Change" : "Fill in"}</Button>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {tab === "temperatures" && (
        <Card>
          <CardHeader title="Temperatures" description="Readings cannot be edited. If one was wrong, add another with a note."
            action={d.canRecord && isToday && d.points.length ? <Button className="shrink-0 whitespace-nowrap" onClick={() => setReading({ pointId: "" })}><Thermometer className="size-4" /> Add reading</Button> : undefined} />
          {!d.temperatures.length ? <EmptyState icon={<Thermometer className="size-8" />} title="No temperatures for this day" /> : (
            <Table stack>
              <thead><tr><Th>Due</Th><Th>Where</Th><Th className="text-right">Reading</Th><Th>Limit</Th><Th>Result</Th><Th>Recorded</Th><Th></Th></tr></thead>
              <tbody>
                {d.temperatures.map((x, i) => (
                  <tr key={`${x.point_id}-${x.slot}-${i}`} className="border-t border-ink-700/60">
                    <Td label="Due" className="tabular-nums text-ink-300">{x.slot ?? "Extra"}</Td>
                    <Td label="Where"><div className="text-ink-100">{x.name}</div><div className="text-xs text-ink-400">{x.branch}</div></Td>
                    <Td label="Reading" className="whitespace-nowrap text-right tabular-nums text-ink-100">{x.value_c === null ? "—" : `${x.value_c} °C`}</Td>
                    <Td label="Limit" className="whitespace-nowrap text-ink-300">{limitText(x.min_c, x.max_c)}</Td>
                    <Td label="Result"><Status s={x.status} /></Td>
                    <Td label="Recorded" className="text-xs text-ink-300">{x.recorded_at && <>{clock(x.recorded_at)}{x.late ? " (late)" : ""} · {x.recorded_by ?? "Former user"}</>}{x.note && <div className="text-ink-200">{x.note}</div>}</Td>
                    <Td>{d.canRecord && x.status === "breach" && x.log_id && <Button variant="secondary" onClick={() => setFix({ source: "temperature", sourceId: x.log_id!, title: `${x.name}: ${x.value_c} °C`, details: x.note ?? "", priority: "high", photoRequired: false })}>Fix it</Button>}
                      {d.canRecord && isToday && x.status !== "ok" && x.status !== "breach" && d.points.some((p) => p.id === x.point_id) &&
                      <Button variant="secondary" onClick={() => setReading({ pointId: x.point_id })}>Record</Button>}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}

      {tab === "photos" && (
        <Card>
          <CardHeader title="Photo checks" description={`Look at each photo and mark it OK or Problem. Photos are deleted after ${d.photoRetentionDays === 1 ? "24 hours" : `${d.photoRetentionDays} days`}; results stay.`}
            action={d.canRecord && isToday && d.photosAvailable && d.cameras.length ? <Button className="shrink-0 whitespace-nowrap" onClick={() => setAsking(true)}><Camera className="size-4" /> One camera</Button> : undefined} />
          {!d.photos.length ? <EmptyState icon={<Camera className="size-8" />} title="No photos for this day" /> : (
            <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 xl:grid-cols-3">
              {d.photos.map((p) => (
                <button key={p.id} onClick={() => setPhoto(p)} disabled={p.status !== "captured"} className="overflow-hidden rounded-xl border border-ink-700 bg-ink-850 text-left enabled:hover:border-ink-400">
                  <div className="flex aspect-video items-center justify-center bg-ink-900 text-center text-xs text-ink-400">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {p.has_image ? <img src={`/api/tenant/hygiene/photos/${p.id}/image`} alt={`${p.camera} at ${clock(p.captured_at)}`} loading="lazy" className="size-full object-cover" />
                      : p.status === "pending" ? "Taking the photo…" : <span className="px-4"><ImageOff className="mx-auto mb-1 size-5" />{p.status === "failed" ? `Photo not taken. ${p.error ?? ""}` : "Photo deleted after the storage period"}</span>}
                  </div>
                  <div className="flex items-start justify-between gap-2 p-3">
                    <div className="min-w-0"><div className="truncate text-sm text-ink-100">{p.camera}</div>
                      <div className="text-xs text-ink-400">{p.branch} · {clock(p.captured_at ?? p.due_at)}{p.source === "manual" ? " · extra" : ""}</div>
                      {p.review === "problem" && <div className="mt-1 text-xs text-ink-200">{p.problems.map((x) => d.problems[x]).join(", ")}</div>}</div>
                    {p.review === "ok" ? <Badge tone="good" dot>OK</Badge> : p.review === "problem" ? <Badge tone="critical" dot>Problem</Badge> : p.status === "captured" ? <Badge tone="warning" dot>To check</Badge> : null}
                  </div>
                </button>
              ))}
            </div>
          )}
        </Card>
      )}
      <p className="mt-4 text-xs text-ink-400">Times are India time. Tell staff that cameras take these photos. {d.canTeach && <Link className="text-accent-300 hover:underline" href="/app/users">Choose who may fill this in</Link>}</p>

      {task && <TaskDialog task={task} day={d.day} onClose={() => setTask(null)} onSaved={reload} />}
      {reading && <ReadingDialog points={d.points} initial={reading.pointId} onClose={() => setReading(null)} onSaved={reload} />}
      {asking && <AskPhoto cameras={d.cameras} onClose={() => setAsking(false)} onSaved={reload} />}
      {photo && <ReviewDialog photo={photo} problems={d.problems} canRecord={d.canRecord} onClose={() => setPhoto(null)} onSaved={reload} onFix={(f) => { setPhoto(null); setFix(f); }} />}
      {fix && <TaskForm draft={fix} onClose={() => setFix(null)} />}
    </>
  );
}

function useSave(onSaved: () => Promise<void>, onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); await onSaved(); onClose(); }
    catch (e) { setErr(e instanceof Error && e.constructor === Error ? e.message : errorMessage(e)); setBusy(false); }
  };
  return { busy, err, save };
}
type DialogProps = { onClose: () => void; onSaved: () => Promise<void> };

function TaskDialog({ task, day, onClose, onSaved }: DialogProps & { task: Task; day: string }) {
  const [problem, setProblem] = useState(task.status === "problem");
  const [note, setNote] = useState(task.note ?? "");
  const [file, setFile] = useState<File | null>(null);
  const { busy, err, save } = useSave(onSaved, onClose);
  const needPhoto = task.photo_required && !task.has_photo && !problem;
  return (
    <Modal open title={task.title} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(async () => {
        const photoJpeg = file ? await photoToJpeg(file) : undefined;
        await api(`/tenant/hygiene/checklist-items/${task.id}/entry`, { method: "POST", body: { day, result: problem ? "problem" : "done", note, photoJpeg } });
      }); }}>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant={problem ? "secondary" : "primary"} aria-pressed={!problem} onClick={() => setProblem(false)}><Check className="size-4" /> Done</Button>
          <Button type="button" variant={problem ? "primary" : "secondary"} aria-pressed={problem} onClick={() => setProblem(true)}><TriangleAlert className="size-4" /> Problem</Button>
        </div>
        <Field label={problem ? "What is the problem?" : "Note (optional)"}><Textarea rows={3} maxLength={500} required={problem} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <Field label={needPhoto ? "Photo (needed)" : "Photo (optional)"} hint={task.has_photo ? "A photo is already saved. A new one replaces it." : undefined}>
          <Input type="file" accept="image/*" capture="environment" required={needPhoto} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        {err && <Alert tone="critical">{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={busy}>{busy ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}

function ReadingDialog({ points, initial, onClose, onSaved }: DialogProps & { points: Point[]; initial: string }) {
  const [id, setId] = useState(initial || points[0]!.id);
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const { busy, err, save } = useSave(onSaved, onClose);
  const p = points.find((x) => x.id === id)!;
  const v = value.trim() === "" ? NaN : Number(value);
  const outside = !Number.isNaN(v) && ((p.min_c !== null && v < p.min_c) || (p.max_c !== null && v > p.max_c));
  return (
    <Modal open title="Record temperature" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(() => api(`/tenant/hygiene/temperature-points/${id}/readings`, { method: "POST", body: { valueC: v, note } })); }}>
        <Field label="Where"><Select value={id} onChange={(e) => setId(e.target.value)}>{points.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
        <Field label="Temperature (°C)" hint={`Limit: ${limitText(p.min_c, p.max_c)}. For a freezer, type the minus sign.`}>
          <Input type="number" step="0.1" min={-100} max={500} required autoFocus value={value} onChange={(e) => setValue(e.target.value)} /></Field>
        {outside && <Alert tone="warning">{v} °C is outside the limit. Check the number, then write what you did.</Alert>}
        <Field label={outside ? "What did you do about it?" : "Note (optional)"}><Textarea rows={2} maxLength={500} required={outside} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {err && <Alert tone="critical">{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={busy}>{busy ? "Saving…" : "Save reading"}</Button></div>
      </form>
    </Modal>
  );
}

function AskPhoto({ cameras, onClose, onSaved }: DialogProps & { cameras: Day["cameras"] }) {
  const [id, setId] = useState(cameras[0]!.id);
  const { busy, err, save } = useSave(onSaved, onClose);
  return (
    <Modal open title="Take a photo now" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(() => api("/tenant/hygiene/photos", { method: "POST", body: { cameraId: id } })); }}>
        <Field label="Camera" hint="The photo appears here in about a minute."><Select value={id} onChange={(e) => setId(e.target.value)}>
          {cameras.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status === "offline" ? " (offline)" : ""}</option>)}</Select></Field>
        {err && <Alert tone="critical">{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={busy}>{busy ? "Asking…" : "Take photo"}</Button></div>
      </form>
    </Modal>
  );
}

function ReviewDialog({ photo: p, problems, canRecord, onClose, onSaved, onFix }: DialogProps & { onFix: (d: TaskDraft) => void; photo: Photo; problems: Record<string, string>; canRecord: boolean }) {
  const [picked, setPicked] = useState<string[]>(p.problems);
  const [note, setNote] = useState(p.note ?? "");
  const { busy, err, save } = useSave(onSaved, onClose);
  const send = (review: "ok" | "problem") => save(() => api(`/tenant/hygiene/photos/${p.id}/review`, { method: "POST", body: { review, problems: review === "ok" ? [] : picked, note } }));
  return (
    <Modal open title={`${p.camera}, ${clock(p.captured_at)}`} onClose={onClose} width="max-w-3xl">
      <div className="space-y-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {p.has_image ? <a href={`/api/tenant/hygiene/photos/${p.id}/image`} target="_blank"><img src={`/api/tenant/hygiene/photos/${p.id}/image`} alt={`${p.camera} at ${clock(p.captured_at)}`} className="max-h-[50vh] w-full rounded-lg bg-ink-900 object-contain" /></a>
          : <Alert>The photo was deleted after the storage period. The result is kept.</Alert>}
        {p.stream === "sub" && <p className="text-xs text-ink-400">Taken from the camera&apos;s smaller stream, so details may be hard to see.</p>}
        {p.review && <p className="text-sm text-ink-300">Marked {p.review === "ok" ? "OK" : "Problem"} by {p.reviewed_by ?? "a former user"}.</p>}
        {canRecord && p.review === "problem" && <Button variant="secondary" onClick={() => onFix({ source: "photo", sourceId: p.id, title: `${p.camera}: ${p.problems.map((x) => problems[x]).join(", ")}`.slice(0, 200), details: p.note ?? "" })}>Create a task to fix this</Button>}
        {canRecord && p.has_image && <>
          <div className="flex flex-wrap gap-2" role="group" aria-label="What is wrong?">
            {Object.entries(problems).map(([k, label]) => {
              const on = picked.includes(k);
              return <button key={k} type="button" aria-pressed={on} onClick={() => setPicked(on ? picked.filter((x) => x !== k) : [...picked, k])}
                className={cx("h-10 rounded-lg border px-3 text-sm", on ? "border-critical bg-critical/15 text-strong" : "border-ink-600 text-ink-300 hover:text-strong")}>{label}</button>;
            })}
          </div>
          <Field label="Note (optional)"><Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          {err && <Alert tone="critical">{err}</Alert>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" disabled={busy || !picked.length} onClick={() => void send("problem")}><TriangleAlert className="size-4" /> Mark Problem</Button>
            <Button disabled={busy || picked.length > 0} onClick={() => void send("ok")}><Check className="size-4" /> Mark OK</Button>
          </div>
        </>}
      </div>
    </Modal>
  );
}
