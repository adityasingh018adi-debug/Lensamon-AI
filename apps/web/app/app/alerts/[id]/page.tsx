"use client";
import Link from "next/link";
import { use, useState } from "react";
import { ArrowLeft, ImageOff } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { dateTime, humanize } from "@/lib/format";
import { Alert, Badge, Button, ButtonLink, Card, CardHeader, PageHeader, Select, Spinner, Table, Td, Textarea, Th } from "@/components/ui";
import { ClipDownload, ClipPlayer, type Clip } from "@/components/monitoring";
import { TaskForm, TaskStatus, type Task } from "@/components/tasks";
import { AlertStatusBadge, PriorityBadge, TYPE_LABEL, VerificationBadge, alertRef } from "@/components/ai";

type Detail = {
  alert: {
    id: string; camera_id: string; camera_name: string; branch_name: string | null; rule_id: string | null; rule_name: string | null; zone_name: string | null;
    detection_type: string; priority: string; status: string; verification: string; title: string; description: string | null;
    first_seen_at: string; last_seen_at: string; event_count: number; max_confidence: number | null; snapshot_url: string | null; snapshot_expired: boolean;
    acknowledged_at: string | null; acknowledged_by_name: string | null; resolved_at: string | null; resolved_by_name: string | null; resolution_note: string | null;
    assigned_to: string | null; assigned_name: string | null; escalated_at: string | null; clip?: Clip;
  };
  events: { id: string; label: string | null; confidence: number; frame_ts: string; message: string | null; object_count: number; inference_ms: number | null;
    model_name: string | null; model_version: string | null; snapshot_url: string | null }[];
  actions: { id: string; action: string; note: string | null; created_at: string; actor_name: string | null }[];
  canManage: boolean; people: { id: string; name: string }[];
};

const ACTION_TEXT: Record<string, string> = {
  acknowledged: "acknowledged the alert", under_review: "started a review", assigned: "assigned the alert", unassigned: "removed the assigned person", escalated: "told the managers again", resolved: "resolved the alert", dismissed: "dismissed the alert", confirmed: "confirmed it was a real event",
  false_positive: "marked it as a false alarm", reopened: "reopened the alert", comment: "commented", notified: "sent notifications",
};

export default function AlertDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { me } = useSession();
  const { data, error, reload } = useApi<Detail>(`/tenant/alerts/${id}`);
  const tasks = useApi<{ tasks: Task[] }>(`/tenant/tasks?show=all&alertId=${id}`);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [view, setView] = useState<"photo" | "clip">("photo");
  const [shown, setShown] = useState<string | null>(null);

  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const { alert: a, events, actions, canManage, people } = data;
  const open = ["open", "notified", "acknowledged", "under_review"].includes(a.status);
  const image = shown ?? a.snapshot_url;

  const act = async (action: string, withNote = false, extra: object = {}) => {
    setBusy(true); setMsg(null);
    try {
      await api(`/tenant/alerts/${id}/actions`, { method: "POST", body: { action, ...extra, ...(withNote && note.trim() ? { note: note.trim() } : {}) } });
      if (withNote) setNote("");
      await reload();
    } catch (e) { setMsg({ tone: "critical", text: errorMessage(e) }); } finally { setBusy(false); }
  };

  return (
    <>
      <Link href="/app/alerts" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Alerts</Link>
      <PageHeader title={a.title} description={`${alertRef(a.id)} · ${a.camera_name}${a.branch_name ? ` · ${a.branch_name}` : ""}`}
        actions={<><PriorityBadge priority={a.priority} /><AlertStatusBadge status={a.status} /><VerificationBadge verification={a.verification} />{a.escalated_at && <Badge tone="critical">Escalated</Badge>}</>} />
      {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="self-start overflow-hidden lg:col-span-2">
          {a.clip && <div className="flex gap-1 border-b border-ink-700 p-2" role="group" aria-label="Evidence">
            {(["photo", "clip"] as const).map((v) => <Button key={v} variant={view === v ? "secondary" : "ghost"} aria-pressed={view === v} onClick={() => setView(v)}>{v === "photo" ? "Photo" : "10-second video"}</Button>)}</div>}
          <div className="aspect-video bg-black">
            {view === "clip" && a.clip ? <ClipPlayer clip={a.clip} poster={a.snapshot_url} reload={reload} /> : image ? <img src={image} alt={`Evidence snapshot for ${a.title}`} className="size-full object-contain" />
              : <div className="flex size-full flex-col items-center justify-center gap-2 text-xs text-ink-400"><ImageOff className="size-5" />
                  {a.snapshot_expired ? "The snapshot was deleted after the retention period." : "No snapshot for this alert."}</div>}
          </div>
          {a.description && <p className="border-b border-ink-700 px-4 py-3 text-sm text-ink-100"><span className="font-semibold">Reason:</span> {a.description}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-ink-300">
            <span>{view === "clip" ? "The video runs from 5 seconds before to 5 seconds after the AI saw it. It has no boxes and no sound." : <>{shown ? "Showing a selected detection." : "Snapshot from the first detection."} The box marks what the AI detected{a.zone_name ? "; the shaded area is the zone" : ""}.</>}</span>
            <span className="flex flex-wrap items-center"><ClipDownload clip={a.clip ?? null} /><ButtonLink variant="ghost" href={`/app/cameras/${a.camera_id}`}>Open live camera</ButtonLink></span>
          </div>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Details" />
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 px-5 py-4 text-sm">
              <dt className="text-ink-400">Type</dt><dd className="text-ink-100">{TYPE_LABEL[a.detection_type] ?? a.detection_type}</dd>
              <dt className="text-ink-400">Rule</dt><dd className="text-ink-100">{a.rule_name ?? "—"}{a.zone_name ? ` (zone: ${a.zone_name})` : ""}</dd>
              <dt className="text-ink-400">First seen</dt><dd className="text-ink-100">{dateTime(a.first_seen_at)}</dd>
              <dt className="text-ink-400">Last seen</dt><dd className="text-ink-100">{dateTime(a.last_seen_at)}</dd>
              <dt className="text-ink-400">Detections</dt><dd className="text-ink-100">{a.event_count}</dd>
              {a.max_confidence !== null && <><dt className="text-ink-400">{a.detection_type === "area_check" ? "Looks different" : "Top confidence"}</dt><dd className="text-ink-100">{Math.round(a.max_confidence * 100)}%</dd></>}
              <dt className="text-ink-400">Assigned to</dt><dd className="text-ink-100">{a.assigned_name ?? "Nobody"}</dd>
              {a.acknowledged_at && <><dt className="text-ink-400">Acknowledged</dt><dd className="text-ink-100">{a.acknowledged_by_name ?? "—"}, {dateTime(a.acknowledged_at)}</dd></>}
              {a.resolved_at && <><dt className="text-ink-400">Closed</dt><dd className="text-ink-100">{a.resolved_by_name ?? "—"}, {dateTime(a.resolved_at)}</dd></>}
              {a.resolution_note && <><dt className="text-ink-400">Note</dt><dd className="text-ink-100">{a.resolution_note}</dd></>}
            </dl>
          </Card>

          {(canManage || !!tasks.data?.tasks.length) && (
            <Card>
              <CardHeader title="Fix-it task" description="Give the repair to someone, with a time and a photo." />
              <div className="space-y-3 p-5">
                {tasks.data?.tasks.map((t) => <Link key={t.id} href={`/app/tasks/${t.id}`} className="flex items-center justify-between gap-3 text-sm text-ink-100 hover:text-strong"><span className="min-w-0"><span className="block truncate">{t.title}</span><span className="text-xs text-ink-400">{t.assigned_name ?? "Nobody has it yet"}</span></span><TaskStatus task={t} /></Link>)}
                {canManage && tasks.data && !tasks.data.tasks.some((t) => t.status === "open" || t.status === "done") && <Button variant="secondary" onClick={() => setAdding(true)}>Create task</Button>}
              </div>
            </Card>
          )}
          {adding && <TaskForm draft={{ source: "alert", sourceId: id, title: a.title, details: a.description ?? "", priority: a.priority }} onClose={() => setAdding(false)} onSaved={tasks.reload} />}

          {canManage && (
            <Card>
              <CardHeader title="Actions" />
              <div className="space-y-3 p-5">
                <div className="flex flex-wrap gap-2">
                  {["open", "notified"].includes(a.status) && <Button disabled={busy} onClick={() => act("acknowledge")}>Acknowledge</Button>}
                  {open && a.status !== "under_review" && <Button variant="secondary" disabled={busy} onClick={() => act("review")}>Start review</Button>}
                  {open && <Button variant="secondary" disabled={busy} onClick={() => act("resolve", true)}>Resolve</Button>}
                  {open && <Button variant="ghost" disabled={busy} onClick={() => act("dismiss", true)}>Dismiss</Button>}
                  {!open && <Button variant="secondary" disabled={busy} onClick={() => act("reopen")}>Reopen</Button>}
                </div>
                {open && <div className="border-t border-ink-700 pt-3">
                  <label className="block text-xs text-ink-300">Who handles this?
                    <Select className="mt-1" disabled={busy} value={a.assigned_to ?? ""} onChange={(e) => act("assign", false, { assigneeId: e.target.value || null })}>
                      <option value="">Nobody</option>
                      {a.assigned_to && !people.some((p) => p.id === a.assigned_to) && <option value={a.assigned_to} disabled>{a.assigned_name} (no access now)</option>}
                      {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === me.user.id ? " (me)" : ""}</option>)}
                    </Select></label>
                  <p className="mt-1 text-xs text-ink-400">The person gets a message. Only people who can manage alerts and see this camera are listed.</p>
                </div>}
                <div className="flex flex-wrap gap-2 border-t border-ink-700 pt-3">
                  <span className="w-full text-xs text-ink-400">Was this a real event? Your answer is used to measure accuracy.</span>
                  <Button variant="secondary" disabled={busy || a.verification === "confirmed"} onClick={() => act("confirm")}>Yes, real event</Button>
                  <Button variant="secondary" disabled={busy || a.verification === "false_positive"} onClick={() => act("false_positive", true)}>No, false alarm</Button>
                </div>
                <div className="border-t border-ink-700 pt-3">
                  <Textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (added to resolve / dismiss / false alarm, or post as a comment)" aria-label="Note" />
                  <Button className="mt-2" variant="ghost" disabled={busy || !note.trim()} onClick={() => act("comment", true)}>Add comment</Button>
                </div>
              </div>
            </Card>
          )}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Detections in this alert" description="Newest first (up to 100). Click a row with a snapshot to view it." />
          <Table stack>
            <thead><tr><Th>Time</Th><Th>What</Th><Th className="text-right">Confidence</Th><Th>Model</Th><Th /></tr></thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id} className={e.snapshot_url ? "cursor-pointer hover:bg-ink-800/60" : undefined} onClick={() => { if (e.snapshot_url) { setShown(e.snapshot_url); setView("photo"); } }}>
                  <Td label="Time" className="whitespace-nowrap text-xs">{dateTime(e.frame_ts)}</Td>
                  <Td label="What" className="text-xs">{e.message ?? humanize(e.label ?? "")}</Td>
                  <Td label="Confidence" className="text-right tabular-nums text-xs">{e.label === "people_low" ? "–" : `${Math.round(e.confidence * 100)}%`}</Td>
                  <Td label="Model" className="text-xs text-ink-400">{e.model_name ? `${e.model_name} ${e.model_version ?? ""}` : "—"}{e.inference_ms !== null ? ` · ${e.inference_ms} ms` : ""}</Td>
                  <Td className="text-xs">{e.snapshot_url ? (shown === e.snapshot_url ? "Showing" : "View") : ""}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
        <Card className="self-start">
          <CardHeader title="Activity" />
          {actions.length === 0 ? <p className="px-5 py-5 text-sm text-ink-400">No one has acted on this alert yet.</p> : (
            <ol className="space-y-3 px-5 py-4">
              {actions.map((x) => (
                <li key={x.id} className="text-sm">
                  <div className="text-ink-100"><span className="font-medium">{x.actor_name ?? (["notified", "escalated"].includes(x.action) ? "Lensmon AI" : "Someone")}</span> {ACTION_TEXT[x.action] ?? x.action}</div>
                  {x.note && <div className="mt-0.5 whitespace-pre-wrap rounded-md bg-ink-900 px-2 py-1 text-xs text-ink-200">{x.note}</div>}
                  <div className="mt-0.5 text-[11px] text-ink-400">{dateTime(x.created_at)}</div>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </>
  );
}
