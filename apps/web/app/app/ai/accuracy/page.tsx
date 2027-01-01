"use client";
/** Mark alerts as real or false, see how right each rule is, and apply a better setting where one is often wrong. */
import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Check, ImageOff, Lightbulb, Undo2, X } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { Alert, Button, Card, CardHeader, EmptyState, PageHeader, Spinner, Stat, Table, Td, Th } from "@/components/ui";
import { TYPE_LABEL } from "@/components/ai";

type Suggestion = { field: "confidenceThreshold" | "minDurationSec" | "minChangedPct"; from: number; to: number; measured: { stops: number; falseAlarms: number; loses: number; real: number } | null };
type Rule = { id: string; name: string; detection_type: string; is_enabled: boolean; camera_id: string; camera: string; alerts: number; real: number; wrong: number; unmarked: number; rightPct: number | null; suggestion: Suggestion | null };
type Data = { rules: Rule[]; minMarks: number; total: { alerts: number; real: number; wrong: number; unmarked: number; rightPct: number | null } };
type Row = { id: string; title: string; description: string | null; camera_name: string; rule_name: string | null; first_seen_at: string; snapshot_url: string | null };
const when = (d: string) => new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const secs = (n: number) => (n >= 120 ? `${Math.round(n / 60)} minutes` : `${n} seconds`);

function words(s: Suggestion) {
  const change = s.field === "confidenceThreshold" ? `Ask AI to be ${Math.round(s.to * 100)}% sure instead of ${Math.round(s.from * 100)}%.`
    : s.field === "minDurationSec" ? `Alert only after ${secs(s.to)} instead of ${s.from ? secs(s.from) : "at once"}.` : `Alert when ${s.to}% of the area looks different instead of ${s.from}%.`;
  const m = s.measured;
  return { change, effect: m ? `On the alerts you marked, this would have stopped ${m.stops} of ${m.falseAlarms} false alarms and hidden ${m.loses} of ${m.real} real events.` : "The effect cannot be worked out in advance. Try it, and keep marking." };
}

export default function AccuracyPage() {
  const { data, error, reload } = useApi<Data>("/tenant/ai/accuracy");
  const { can } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  if (!data) return error ? <Alert tone="critical">{error}</Alert> : <Spinner />;
  const t = data.total, better = data.rules.filter((r) => r.suggestion);
  const apply = async (r: Rule) => {
    setBusy(r.id); setMsg(null);
    try { await api(`/tenant/rules/${r.id}/suggestion`, { method: "POST", body: { field: r.suggestion!.field, to: r.suggestion!.to } }); setMsg({ tone: "good", text: `"${r.name}" on ${r.camera} was changed. It works the new way within a minute.` }); await reload(); }
    catch (e) { setMsg({ tone: "critical", text: errorMessage(e) }); } finally { setBusy(null); }
  };
  return (
    <>
      <Link href="/app/ai" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-300 hover:text-strong"><ArrowLeft className="size-4" /> AI detection</Link>
      <PageHeader title="AI accuracy" description="Tell Lensmon which alerts were real. It shows how often each rule is right and suggests a better setting." />
      <div className="space-y-4">
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Right" value={t.rightPct === null ? "—" : `${t.rightPct}%`} sub={t.rightPct === null ? `Mark at least ${data.minMarks} alerts to see this` : `of ${t.real + t.wrong} marked alerts, 30 days`} />
          <Stat label="Real events" value={t.real} /><Stat label="False alarms" value={t.wrong} /><Stat label="Not marked yet" value={t.unmarked} />
        </div>
        {can("alerts.manage") && <Marking onMarked={reload} />}
        {better.length > 0 && (
          <Card>
            <CardHeader title="Suggested changes" description="For rules that are wrong at least 4 times in 10. Nothing changes until you press Apply." />
            <ul className="divide-y divide-ink-700/60">
              {better.map((r) => { const w = words(r.suggestion!); return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
                  <Lightbulb className="size-5 shrink-0 text-warning" aria-hidden />
                  <div className="min-w-0 flex-1 basis-64"><div className="text-sm font-medium text-ink-100">{r.name} <span className="font-normal text-ink-400">{r.camera}</span></div>
                    <div className="mt-0.5 text-sm text-ink-200">{w.change}</div><div className="mt-0.5 text-xs text-ink-400">{w.effect}</div></div>
                  <Button disabled={!!busy} onClick={() => void apply(r)}>{busy === r.id ? "Applying…" : "Apply"}</Button>
                </li>); })}
            </ul>
          </Card>
        )}
        <Card>
          <CardHeader title="Each rule, last 30 days" description={`A percentage appears after ${data.minMarks} marks. Missed events are not counted: AI cannot report what it did not see.`} />
          {!data.rules.length ? <EmptyState title="No alerts yet">When a rule raises an alert, it appears here.</EmptyState> : (
            <Table stack>
              <thead><tr><Th>Rule</Th><Th>Camera</Th><Th className="text-right">Alerts</Th><Th className="text-right">Real</Th><Th className="text-right">False</Th><Th className="text-right">Not marked</Th><Th className="text-right">Right</Th></tr></thead>
              <tbody>{data.rules.map((r) => (
                <tr key={r.id}>
                  <Td><Link href={`/app/cameras/${r.camera_id}/ai`} className="font-medium text-ink-100 hover:text-strong">{r.name}</Link><div className="text-xs text-ink-400">{TYPE_LABEL[r.detection_type] ?? r.detection_type}{r.is_enabled ? "" : " · off"}</div></Td>
                  <Td label="Camera">{r.camera}</Td>
                  <Td label="Alerts" className="text-right tabular-nums">{r.alerts}</Td><Td label="Real" className="text-right tabular-nums">{r.real}</Td><Td label="False" className="text-right tabular-nums">{r.wrong}</Td>
                  <Td label="Not marked" className="text-right tabular-nums">{r.unmarked}</Td><Td label="Right" className="text-right font-medium tabular-nums">{r.rightPct === null ? "—" : `${r.rightPct}%`}</Td>
                </tr>))}</tbody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}

/** One alert photo at a time: real or false. */
function Marking({ onMarked }: { onMarked: () => Promise<unknown> }) {
  const [queue, setQueue] = useState<Row[] | null>(null);
  const [last, setLast] = useState<Row | null>(null);
  const [done, setDone] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = async (skip: string[] = []) => {
    const from = encodeURIComponent(new Date(Date.now() - 30 * 86_400_000).toISOString());
    setQueue((await api<{ alerts: Row[] }>(`/tenant/alerts?status=all&verification=unverified&limit=40&from=${from}`)).alerts.filter((a) => !skip.includes(a.id)));
  };
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(null); try { await fn(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); } };
  const cur = queue?.[0];
  const mark = (action: "confirm" | "false_positive") => run(async () => {
    await api(`/tenant/alerts/${cur!.id}/actions`, { method: "POST", body: { action } });
    setLast(cur!); setDone((n) => n + 1);
    const rest = queue!.slice(1);
    if (rest.length) setQueue(rest); else await load();
    await onMarked();
  });
  return (
    <Card>
      <CardHeader title="Was this alert right?" description={done ? `${done} marked now. Thank you.` : "Look at the photo and press one button. Ten a day for a week is enough to start."} />
      <div className="p-5">
        {err && <div className="mb-4"><Alert tone="critical">{err}</Alert></div>}
        {!queue ? <Button disabled={busy} onClick={() => void run(() => load())}>{busy ? "Loading…" : "Start marking"}</Button>
          : !cur ? <EmptyState title="All alerts are marked">New alerts appear here as they come.</EmptyState> : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            {cur.snapshot_url ? <img key={cur.id} src={cur.snapshot_url} alt={`Alert photo: ${cur.title}`} className="aspect-video w-full rounded-lg bg-black object-contain" />
              : <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-lg bg-ink-950 text-sm text-ink-400"><ImageOff className="size-6" aria-hidden /> The photo was deleted</div>}
            <div className="flex flex-col gap-3">
              <div><div className="font-medium text-strong">{cur.title}</div><div className="mt-1 text-sm text-ink-300">{cur.camera_name}, {when(cur.first_seen_at)}</div>
                {cur.description && <div className="mt-1 text-sm text-ink-300">{cur.description}</div>}{cur.rule_name && <div className="mt-1 text-xs text-ink-400">Rule: {cur.rule_name}</div>}</div>
              <Button className="min-h-12 justify-center" disabled={busy} onClick={() => void mark("confirm")}><Check className="size-5" /> Yes, real event</Button>
              <Button variant="secondary" className="min-h-12 justify-center" disabled={busy} onClick={() => void mark("false_positive")}><X className="size-5" /> False alarm</Button>
              <div className="flex flex-wrap gap-2"><Button variant="ghost" disabled={busy || queue.length < 2} onClick={() => setQueue([...queue.slice(1), cur])}>Not sure, skip</Button>
                {last && <Button variant="ghost" disabled={busy} onClick={() => { setQueue([last, ...queue.filter((x) => x.id !== last.id)]); setLast(null); }}><Undo2 className="size-4" /> Back</Button>}</div>
              <p className="text-xs text-ink-400">False alarm also closes the alert.</p>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
