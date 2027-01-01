"use client";
import Link from "next/link";
import { use, useState } from "react";
import { ArrowLeft, Check, ImageOff } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { dateTime } from "@/lib/format";
import { PriorityBadge } from "@/components/ai";
import { photoToJpeg } from "@/components/hygiene";
import { DoneForm, DueField, dueLabel, fromBox, SOURCE_LABEL, TaskForm, TaskStatus, type Task } from "@/components/tasks";
import { Alert, Button, Card, CardHeader, Field, Modal, PageHeader, Spinner, Textarea } from "@/components/ui";

type Detail = { task: Task & { has_before: boolean; has_after: boolean }; events: { id: string; action: string; note: string | null; created_at: string; actor: string | null }[]; photoDays: number; canWork: boolean; canManage: boolean; canCheck: boolean };
const DID: Record<string, string> = { created: "created the task", edited: "changed the task", assigned: "gave the task", unassigned: "removed the person", done: "finished the work", approved: "checked it: fixed", sent_back: "sent it back", cancelled: "cancelled the task", comment: "wrote", overdue: "reminded about the late task" };

function Photo({ id, which, has, had, version }: { id: string; which: "before" | "after"; has: boolean; had: boolean; version: string }) {
  const src = `/api/tenant/tasks/${id}/photo/${which}?v=${encodeURIComponent(version)}`;
  return (
    <figure>
      <figcaption className="mb-1.5 text-xs font-medium text-ink-300">{which === "before" ? "Before" : "After"}</figcaption>
      <div className="lm-well flex aspect-video items-center justify-center overflow-hidden rounded-lg bg-ink-900 text-xs text-ink-400">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {has ? <a href={src} target="_blank" className="size-full"><img src={src} alt={which === "before" ? "The problem" : "The finished work"} className="size-full object-contain" /></a>
          : <span className="px-4 text-center"><ImageOff className="mx-auto mb-1 size-5" />{had ? "Deleted after the storage period" : "No photo"}</span>}
      </div>
    </figure>
  );
}

export default function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { me } = useSession();
  const { data, error, reload } = useApi<Detail>(`/tenant/tasks/${id}`);
  const [dialog, setDialog] = useState<"done" | "edit" | "back" | "cancel" | null>(null);
  const [note, setNote] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!data) return error ? <Alert tone="critical">{error}</Alert> : <Spinner />;
  const { task: t, events, canWork, canManage, canCheck } = data;
  const act = async (path: string, body: object, method = "POST") => {
    setBusy(true); setErr(null);
    try { await api(`/tenant/tasks/${id}${path}`, { method, body }); setDialog(null); setNote(""); await reload(); }
    catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  const ask = (d: typeof dialog) => { setNote(""); setDue(""); setErr(null); setDialog(d); };
  const running = t.status === "open" || t.status === "done";
  return (
    <>
      <Link href="/app/tasks" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Tasks</Link>
      <PageHeader title={t.title} description={`${t.branch}${t.camera ? ` · ${t.camera}` : ""}`} actions={<><PriorityBadge priority={t.priority} /><TaskStatus task={t} /></>} />
      {(err || error) && !dialog && <div className="mb-4"><Alert tone="critical">{err ?? error}</Alert></div>}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <div className="space-y-4 p-5">
              {t.details && <p className="whitespace-pre-wrap text-sm text-ink-100">{t.details}</p>}
              <div className="grid gap-4 sm:grid-cols-2">
                <Photo id={id} which="before" has={t.has_before} had={t.had_before} version={t.id} /><Photo id={id} which="after" has={t.has_after} had={t.had_after} version={t.done_at ?? ""} />
              </div>
              {t.done_note && <p className="text-sm text-ink-100"><span className="font-semibold">What was done:</span> {t.done_note}</p>}
              {(t.has_before || t.has_after) && <p className="text-xs text-ink-400">Photos are deleted after {data.photoDays === 1 ? "24 hours" : `${data.photoDays} days`}. The task and its history stay.</p>}
            </div>
            {canWork && running && <div className="flex flex-wrap gap-2 border-t border-ink-700 px-5 py-4">
              {t.status === "open" && <Button disabled={busy} onClick={() => ask("done")}><Check className="size-4" /> Finished</Button>}
              {t.status === "open" && !t.assigned_to && <Button variant="secondary" disabled={busy} onClick={() => void act("", { assigneeId: me.user.id }, "PATCH")}>I will do it</Button>}
              {t.status === "done" && canCheck && <><Button disabled={busy} onClick={() => void act("/review", { result: "approve" })}><Check className="size-4" /> Fixed, close it</Button>
                <Button variant="secondary" disabled={busy} onClick={() => ask("back")}>Send back</Button></>}
              {t.status === "done" && !canCheck && <p className="text-sm text-ink-300">Finished. Waiting for a manager to check it.</p>}
              {canManage && t.status === "open" && <Button variant="secondary" disabled={busy} onClick={() => ask("edit")}>Change</Button>}
              {canManage && <Button variant="ghost" disabled={busy} onClick={() => ask("cancel")}>Cancel task</Button>}
            </div>}
          </Card>
          <Card>
            <CardHeader title="History" />
            <ol className="space-y-3 px-5 py-4">
              {events.map((e) => <li key={e.id} className="text-sm"><div className="text-ink-100"><span className="font-medium">{e.actor ?? (e.action === "overdue" ? "Lensmon AI" : "Former user")}</span> {DID[e.action] ?? e.action}</div>
                {e.note && <div className="lm-well mt-1 whitespace-pre-wrap rounded-md bg-ink-900 px-2.5 py-1.5 text-xs text-ink-200">{e.note}</div>}<div className="mt-0.5 text-[11px] text-ink-400">{dateTime(e.created_at)}</div></li>)}
            </ol>
            {canWork && <form className="border-t border-ink-700 p-5" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget; void act("/comments", { note: new FormData(f).get("comment") }).then(() => f.reset()); }}>
              <Textarea name="comment" rows={2} maxLength={1000} required placeholder="Write a comment" aria-label="Comment" /><Button className="mt-2" variant="secondary" disabled={busy}>Add comment</Button></form>}
          </Card>
        </div>
        <Card className="self-start">
          <CardHeader title="Details" />
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 px-5 py-4 text-sm">
            {([["Who", t.assigned_name ?? "Nobody yet"], ["Finish by", dueLabel(t.due_at)], ["Photo needed", t.photo_required ? "Yes" : "No"], ["Given by", t.created_name ?? "Former user"], ["Given", dateTime(t.created_at)],
              ...(t.done_at ? [["Finished", `${t.done_name ?? "Former user"}, ${dateTime(t.done_at)}`]] : []), ...(t.closed_at ? [["Closed", `${t.closed_name ?? "Former user"}, ${dateTime(t.closed_at)}`]] : [])] as [string, string][])
              .map(([k, v]) => <div key={k} className="contents"><dt className="text-ink-400">{k}</dt><dd className="text-ink-100">{v}</dd></div>)}
            <dt className="text-ink-400">Came from</dt><dd>{t.source === "alert" ? <Link className="text-accent-300 hover:underline" href={`/app/alerts/${t.source_id}`}>{SOURCE_LABEL.alert}</Link>
              : t.source === "camera" && t.camera_id ? <Link className="text-accent-300 hover:underline" href={`/app/live/check?camera=${t.camera_id}`}>{SOURCE_LABEL.camera}: look again</Link> : <span className="text-ink-100">{SOURCE_LABEL[t.source]}</span>}</dd>
          </dl>
        </Card>
      </div>
      {dialog === "done" && <DoneForm task={t} onClose={() => setDialog(null)} onSaved={reload} toJpeg={photoToJpeg} />}
      {dialog === "edit" && <TaskForm draft={{ source: t.source, title: t.title }} edit={t} onClose={() => setDialog(null)} onSaved={reload} />}
      {(dialog === "back" || dialog === "cancel") && (
        <Modal open title={dialog === "back" ? "Send back" : "Cancel task"} onClose={() => setDialog(null)}>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void (dialog === "back" ? act("/review", { result: "send_back", note, ...(due && { dueAt: fromBox(due) }) }) : act("/cancel", { note })); }}>
            <Field label={dialog === "back" ? "What is still wrong?" : "Why? (optional)"}><Textarea rows={3} maxLength={1000} required={dialog === "back"} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            {dialog === "back" && <DueField value={due} onChange={setDue} />}
            {err && <Alert tone="critical">{err}</Alert>}
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setDialog(null)}>Keep as it is</Button><Button variant={dialog === "back" ? "primary" : "danger"} disabled={busy}>{dialog === "back" ? "Send back" : "Cancel task"}</Button></div>
          </form>
        </Modal>
      )}
    </>
  );
}
