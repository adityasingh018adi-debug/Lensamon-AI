"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { CircleCheckBig, Plus } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { dateTime } from "@/lib/format";
import { PriorityBadge } from "@/components/ai";
import { dueLabel, SOURCE_LABEL, TaskForm, TaskStatus, type Task } from "@/components/tasks";
import { Alert, Button, Card, EmptyState, PageHeader, Select, Spinner, Stat, cx } from "@/components/ui";

type Data = { tasks: Task[]; more: boolean; counts: { open: number; overdue: number; done: number; mine: number; approved_30d: number }; branches: { id: string; name: string }[]; canWork: boolean };
const TABS = [["open", "To do"], ["overdue", "Late"], ["done", "To check"], ["closed", "Closed"], ["all", "All"]] as const;
const EMPTY = { open: "Nothing to fix", overdue: "Nothing is late", done: "Nothing to check", closed: "No closed tasks yet", all: "No tasks yet" };

export default function TasksPage() {
  const { me } = useSession();
  const [show, setShow] = useState<(typeof TABS)[number][0]>("open");
  const [mine, setMine] = useState(false);
  const [branch, setBranch] = useState("");
  const [adding, setAdding] = useState(false);
  const { data: d, error, reload } = useApi<Data>(`/tenant/tasks?${new URLSearchParams({ show, mine: mine ? "1" : "0", ...(branch && { branchId: branch }) })}`);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") void reload(); }, 60_000);
    return () => clearInterval(t);
  }, [reload]);
  if (!d) return error ? <Alert tone="critical">{error}</Alert> : <Spinner />;
  const c = d.counts, count = { open: c.open, overdue: c.overdue, done: c.done } as Record<string, number>;
  return (
    <>
      <PageHeader title="Fix-it tasks" description="Every problem gets a person, a time and a photo of the finished work."
        actions={d.canWork && d.branches.length > 0 ? <Button onClick={() => setAdding(true)}><Plus className="size-4" /> New task</Button> : undefined} />
      {error && <div className="mb-4"><Alert tone="critical">{error}</Alert></div>}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="To do" value={c.open} sub={`${c.mine} for you`} /><Stat label="Late" value={c.overdue} sub="past the finish time" tone={c.overdue ? "critical" : undefined} />
        <Stat label="To check" value={c.done} sub="finished, waiting for a look" tone={c.done ? "warning" : undefined} /><Stat label="Fixed" value={c.approved_30d} sub="last 30 days" />
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Show">
          {TABS.map(([k, l]) => <button key={k} aria-pressed={show === k} onClick={() => setShow(k)} className={cx("rounded-lg px-3 py-2 text-sm", show === k ? "lm-nav-on font-medium text-strong" : "text-ink-300 hover:text-strong")}>{l}{count[k] ? ` ${count[k]}` : ""}</button>)}
        </div>
        <label className="ml-1 flex items-center gap-2 text-sm text-ink-200"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} className="size-4 accent-accent-500" /> Only mine</label>
        {d.branches.length > 1 && <Select className="w-48 sm:ml-auto" aria-label="Location" value={branch} onChange={(e) => setBranch(e.target.value)}><option value="">All locations</option>{d.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}
      </div>
      <Card>
        {!d.tasks.length ? <EmptyState icon={<CircleCheckBig className="size-8" />} title={EMPTY[show]}>{d.canWork && show === "open" ? "Create a task from a camera alert or a failed check, or add one here." : undefined}</EmptyState> : (
          <ul className="divide-y divide-ink-700/60">
            {d.tasks.map((t) => (
              <li key={t.id}><Link href={`/app/tasks/${t.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 transition-colors hover:bg-ink-750/50">
                <div className="min-w-0 flex-1 basis-60">
                  <div className="text-sm font-medium text-ink-100">{t.title}</div>
                  <div className="mt-0.5 text-xs text-ink-400">{t.branch}{t.camera ? ` · ${t.camera}` : ""} · {SOURCE_LABEL[t.source]}</div>
                </div>
                <div className="text-xs text-ink-300 sm:w-52"><div>{t.assigned_name ? `${t.assigned_name}${t.assigned_to === me.user.id ? " (me)" : ""}` : "Nobody has it yet"}</div>
                  <div className={t.overdue ? "text-critical" : "text-ink-400"}>{t.status === "open" ? (t.due_at ? `Finish by ${dueLabel(t.due_at)}` : "No time limit") : t.status === "done" ? `Finished ${dateTime(t.done_at)}` : `Closed ${dateTime(t.closed_at)}`}</div></div>
                <PriorityBadge priority={t.priority} /><TaskStatus task={t} />
              </Link></li>
            ))}
          </ul>
        )}
        {d.more && <p className="border-t border-ink-700 px-5 py-3 text-xs text-ink-400">Showing the first {d.tasks.length}. Choose a location or another list to see the rest.</p>}
      </Card>
      {adding && <TaskForm draft={{ source: "manual", title: "" }} branches={d.branches} onClose={() => setAdding(false)} onSaved={reload} />}
    </>
  );
}
