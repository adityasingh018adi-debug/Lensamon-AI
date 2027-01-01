"use client";
/** Fix-it tasks: shared types, badges and the form used on the alert, food safety and task pages. */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Alert, Badge, Button, Field, Input, Modal, Select, Textarea } from "@/components/ui";

export type Task = {
  id: string; source: "manual" | "alert" | "checklist" | "temperature" | "photo" | "camera"; source_id: string | null; title: string; details: string | null; priority: string; photo_required: boolean;
  status: "open" | "done" | "approved" | "cancelled"; overdue: boolean; due_at: string | null; done_at: string | null; done_note: string | null; closed_at: string | null; created_at: string;
  branch_id: string; branch: string; camera: string | null; camera_id: string | null; assigned_to: string | null; assigned_name: string | null; created_by: string | null; created_name: string | null; done_name: string | null; closed_name: string | null;
  had_before: boolean; had_after: boolean;
};
export const SOURCE_LABEL = { manual: "Added by hand", alert: "Camera alert", checklist: "Checklist", temperature: "Temperature", photo: "Photo check", camera: "Camera round" } as const;
const PRIORITIES = [["critical", "Critical"], ["high", "High"], ["medium", "Medium"], ["low", "Low"]] as const;

export function TaskStatus({ task }: { task: Pick<Task, "status" | "overdue"> }) {
  if (task.overdue) return <Badge tone="critical" dot>Late</Badge>;
  const m = { open: ["accent", "To do"], done: ["warning", "To check"], approved: ["good", "Fixed"], cancelled: ["neutral", "Cancelled"] } as const;
  return <Badge tone={m[task.status][0]} dot>{m[task.status][1]}</Badge>;
}

/** Date and time box values are India time, wherever the browser is. */
export const toBox = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 5.5 * 3600_000).toISOString().slice(0, 16) : "");
export const dueLabel = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "No time limit");
export const fromBox = (v: string) => (v ? `${v}:00+05:30` : null);
const inHours = (h: number) => toBox(new Date(Date.now() + h * 3600_000).toISOString());
/** Tonight, or tomorrow when tonight is less than an hour away. */
const tonight = () => { const d = inHours(1); return d.slice(11) < "22:00" ? `${d.slice(0, 10)}T22:00` : `${inHours(24).slice(0, 10)}T22:00`; };
export function DueField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Finish by (India time)">
      <Input type="datetime-local" value={value} min={inHours(0)} onChange={(e) => onChange(e.target.value)} />
      <span className="mt-2 flex flex-wrap gap-2">
        {([["1 hour", () => inHours(1)], ["4 hours", () => inHours(4)], ["10 pm", tonight], ["No limit", () => ""]] as const).map(([l, f]) =>
          <button key={l} type="button" onClick={() => onChange(f())} className="rounded-md border border-ink-600 px-2.5 py-1.5 text-xs text-ink-200 hover:border-ink-400 hover:text-strong">{l}</button>)}
      </span>
    </Field>
  );
}

export type TaskDraft = { source: Task["source"]; sourceId?: string; title: string; details?: string; priority?: string; photoRequired?: boolean; /** A first name as said or typed; chosen when exactly one person matches. */ who?: string };

/** New task, or changing one (when `edit` is given). */
export function TaskForm({ draft, edit, branches, onClose, onSaved }: { draft: TaskDraft; edit?: Task; branches?: { id: string; name: string }[]; onClose: () => void; onSaved?: () => Promise<void> }) {
  const router = useRouter();
  const { me } = useSession();
  const [branchId, setBranch] = useState(edit?.branch_id ?? branches?.[0]?.id ?? "");
  const [people, setPeople] = useState<{ id: string; name: string }[] | null>(null);
  const [who, setWho] = useState(edit?.assigned_to ?? "");
  const [due, setDue] = useState(edit ? toBox(edit.due_at) : inHours(4));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [existing, setExisting] = useState(false);
  const query = new URLSearchParams(draft.sourceId ? { source: draft.source, sourceId: draft.sourceId } : { branchId }).toString();
  useEffect(() => {
    let off = false;
    setPeople(null);
    api<{ people: { id: string; name: string }[] }>(edit ? `/tenant/tasks/${edit.id}` : `/tenant/tasks/people?${query}`)
      .then((r) => { if (!off) { setPeople(r.people); const named = draft.who ? r.people.filter((p) => p.name.toLowerCase().split(/\s+/).some((x) => draft.who!.toLowerCase().split(/\s+/).includes(x))) : [];
        setWho((w) => (r.people.some((p) => p.id === w) ? w : named.length === 1 ? named[0]!.id : "")); } }).catch((e) => { if (!off) { setPeople([]); setErr(errorMessage(e)); } });
    return () => { off = true; };
  }, [query, edit, draft.who]);
  return (
    <Modal open title={edit ? "Change task" : "New task"} onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        // An unchanged time is not sent, so a late task can still be edited.
        const dueAt = edit && due === toBox(edit.due_at) ? {} : { dueAt: fromBox(due) };
        const body = { title: f.get("title"), details: f.get("details"), priority: f.get("priority"), assigneeId: who || null, photoRequired: f.get("photo") === "on", ...dueAt };
        setBusy(true); setErr(null);
        try {
          if (edit) await api(`/tenant/tasks/${edit.id}`, { method: "PATCH", body });
          else {
            const r = await api<{ id: string }>("/tenant/tasks", { method: "POST", body: { ...body, source: draft.source, ...(draft.sourceId ? { sourceId: draft.sourceId } : { branchId }) } });
            if (!onSaved) { router.push(`/app/tasks/${r.id}`); return; }
          }
          await onSaved?.(); onClose();
        } catch (x) { setErr(errorMessage(x)); setExisting(x instanceof ApiError && x.code === "task_exists"); setBusy(false); }
      }}>
        <Field label="What must be fixed?"><Input name="title" required minLength={2} maxLength={200} defaultValue={edit?.title ?? draft.title} autoFocus={!draft.title && !edit} /></Field>
        <Field label="More details (optional)"><Textarea name="details" rows={2} maxLength={1000} defaultValue={edit?.details ?? draft.details ?? ""} /></Field>
        {!edit && branches && <Field label="Location"><Select value={branchId} onChange={(e) => setBranch(e.target.value)}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Who does it?" hint="They get a message."><Select value={who} disabled={!people} onChange={(e) => setWho(e.target.value)}>
            <option value="">{people ? "Anyone" : "Loading…"}</option>{people?.map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === me.user.id ? " (me)" : ""}</option>)}</Select></Field>
          <Field label="Priority"><Select name="priority" defaultValue={edit?.priority ?? draft.priority ?? "medium"}>{PRIORITIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        </div>
        <DueField value={due} onChange={setDue} />
        <label className="flex items-center gap-2.5 text-sm text-ink-100"><input type="checkbox" name="photo" defaultChecked={edit?.photo_required ?? draft.photoRequired ?? true} className="size-4 accent-accent-500" /> A photo of the finished work is needed</label>
        {err && <Alert tone="critical">{err}{existing && <> <a className="underline" href="/app/tasks">Open tasks</a></>}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={busy || !people}>{busy ? "Saving…" : edit ? "Save" : "Create task"}</Button></div>
      </form>
    </Modal>
  );
}

/** Finishing a task, with the photo taken straight from the phone's camera. */
export function DoneForm({ task, onClose, onSaved, toJpeg }: { task: Task; onClose: () => void; onSaved: () => Promise<void>; toJpeg: (f: File) => Promise<string> }) {
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal open title="Finish task" onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try { await api(`/tenant/tasks/${task.id}/done`, { method: "POST", body: { note, photoJpeg: file ? await toJpeg(file) : undefined } }); await onSaved(); onClose(); }
        catch (x) { setErr(x instanceof Error && x.constructor === Error ? x.message : errorMessage(x)); setBusy(false); }
      }}>
        <Field label={task.photo_required ? "Photo after the work (needed)" : "Photo after the work (optional)"}><Input type="file" accept="image/*" capture="environment" required={task.photo_required} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <Field label="What did you do? (optional)"><Textarea rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {err && <Alert tone="critical">{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={busy}>{busy ? "Saving…" : "Finished"}</Button></div>
      </form>
    </Modal>
  );
}
