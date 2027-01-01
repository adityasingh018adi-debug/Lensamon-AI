"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bell, Download, ImageOff, Search, SlidersHorizontal } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { dateTime, relative } from "@/lib/format";
import { Alert, Badge, Button, ButtonLink, Card, EmptyState, Input, PageHeader, Select, Spinner, Stat, cx } from "@/components/ui";
import { AlertStatusBadge, PRIORITIES, PriorityBadge, TYPE_LABEL, VerificationBadge, alertRef, priorityLabel } from "@/components/ai";

export type AlertRow = {
  id: string; camera_id: string; camera_name: string; branch_name: string | null; rule_id: string | null; rule_name: string | null;
  detection_type: string; priority: string; status: string; verification: string; title: string; description: string | null;
  first_seen_at: string; last_seen_at: string; event_count: number; max_confidence: number | null; snapshot_url: string | null;
  assigned_to: string | null; assigned_name: string | null; escalated_at: string | null;
};
type Counts = { needs_action: number; acknowledged: number; under_review: number; mine: number; critical: number; high: number; today: number; false_positive_30d: number; verified_30d: number };
type ListResp = { alerts: AlertRow[]; counts: Counts; nextBefore: string | null; canManage: boolean };
type CamList = { cameras: { id: string; name: string; branch_name: string }[] };

export default function AlertsPage() {
  return <Suspense><Alerts /></Suspense>;
}

function Alerts() {
  const { can } = useSession();
  // "?camera=" opens the full history of one camera, from the live view.
  const linked = useSearchParams().get("camera") ?? "";
  const [status, setStatus] = useState(linked ? "all" : "active");
  const [priority, setPriority] = useState("");
  const [type, setType] = useState("");
  const [cameraId, setCameraId] = useState(linked);
  const [verification, setVerification] = useState("");
  const [assigned, setAssigned] = useState("");
  const [typed, setTyped] = useState("");
  /** Phones only: the filters stay closed, so the alerts come first. */
  const [showFilters, setShowFilters] = useState(false);
  const filterCount = [status !== "active", priority, type, cameraId, verification, assigned].filter(Boolean).length;
  const [search, setSearch] = useState("");
  useEffect(() => { const t = setTimeout(() => setSearch(typed.trim()), 350); return () => clearTimeout(t); }, [typed]);
  const [data, setData] = useState<ListResp | null>(null);
  const [more, setMore] = useState<AlertRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const cams = useApi<CamList>(can("cameras.view") || can("cameras.manage") ? "/tenant/cameras" : null);

  const query = useMemo(() => {
    const q = new URLSearchParams({ status, limit: "50" });
    if (priority) q.set("priority", priority);
    if (type) q.set("type", type);
    if (cameraId) q.set("cameraId", cameraId);
    if (verification) q.set("verification", verification);
    if (assigned) q.set("assigned", assigned);
    if (search) q.set("search", search);
    return q;
  }, [status, priority, type, cameraId, verification, assigned, search]);

  const latest = useRef(query);
  latest.current = query;
  const load = useCallback(async () => {
    try {
      const r = await api<ListResp>(`/tenant/alerts?${query}`);
      if (latest.current !== query) return; // a newer search was started meanwhile
      setData(r); setMore([]); setNext(r.nextBefore); setError(null);
    } catch (e) { setError(errorMessage(e)); }
  }, [query]);

  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 20_000);
    return () => clearInterval(t);
  }, [load]);

  const loadMore = async () => {
    if (!next) return;
    const q = new URLSearchParams(query); q.set("before", next);
    const r = await api<ListResp>(`/tenant/alerts?${q}`);
    setMore((m) => [...m, ...r.alerts]); setNext(r.nextBefore);
  };

  const act = async (id: string, action: string) => {
    setBusy(id);
    try { await api(`/tenant/alerts/${id}/actions`, { method: "POST", body: { action } }); await load(); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  };

  if (!data && error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const rows = [...data.alerts, ...more];
  const c = data.counts;
  const fpRate = c.verified_30d ? Math.round((c.false_positive_30d / c.verified_30d) * 100) : null;
  const filtered = priority || type || cameraId || verification || assigned || search || status !== "active";

  const exportQuery = new URLSearchParams(query); exportQuery.delete("limit");

  return (
    <>
      <PageHeader title="Violations and alerts" description="Alerts raised by AI rules on cameras you can see. Repeat detections are grouped into one alert."
        actions={<>
          {can("reports.view") && <a href={`/api/tenant/alerts/export.csv?${exportQuery}`} download className="inline-flex h-9 items-center gap-2 rounded-lg border border-ink-600 bg-ink-750 px-3.5 text-sm font-medium text-ink-100 hover:bg-ink-700"><Download className="size-4" aria-hidden /> Export</a>}
          {can("cameras.manage") && <ButtonLink variant="secondary" href="/app/ai">AI detection</ButtonLink>}</>} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Need attention" value={c.needs_action} sub={`${c.acknowledged} acknowledged · ${c.under_review} under review`} tone={c.needs_action ? "warning" : undefined} />
        <Stat label="Critical or high (open)" value={c.critical + c.high} sub={`${c.critical} critical`} tone={c.critical ? "critical" : undefined} />
        <Stat label="New today" value={c.today} sub="India time" />
        <Stat label="False alarms (30 days)" value={fpRate === null ? "—" : `${fpRate}%`} sub={c.verified_30d ? `of ${c.verified_30d} reviewed alerts` : "No alerts reviewed yet"} />
      </div>

      <Card className="mb-4 flex flex-wrap items-end gap-3 px-4 py-3">
        <label className="relative block w-full"><span className="sr-only">Search alerts</span><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-400" aria-hidden />
          <Input type="search" className="pl-9" maxLength={100} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search by words, camera, location, person or alert number" /></label>
        <Button type="button" variant="secondary" className="sm:hidden" aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}><SlidersHorizontal className="size-4" aria-hidden /> Filters{filterCount ? ` (${filterCount})` : ""}</Button>
        <div className={cx("w-full grid-cols-2 gap-3 sm:contents [&_select]:max-sm:!w-full", showFilters ? "grid" : "hidden")}>
        <FilterSelect label="Status" value={status} onChange={setStatus} options={[["active", "All open"], ["new", "New"], ["acknowledged", "Acknowledged"], ["under_review", "Under review"], ["resolved", "Resolved"], ["dismissed", "Dismissed"], ["all", "All"]]} />
        <FilterSelect label="Priority" value={priority} onChange={setPriority} options={[["", "Any priority"], ...PRIORITIES.map((p) => [p, priorityLabel(p)] as [string, string])]} />
        <FilterSelect label="Type" value={type} onChange={setType} options={[["", "Any type"], ...Object.entries(TYPE_LABEL)]} />
        {cams.data && <FilterSelect label="Camera" value={cameraId} onChange={setCameraId} options={[["", "All cameras"], ...cams.data.cameras.map((x) => [x.id, `${x.name} (${x.branch_name})`] as [string, string])]} />}
        <FilterSelect label="Review" value={verification} onChange={setVerification} options={[["", "Any"], ["unverified", "Not reviewed"], ["confirmed", "Confirmed"], ["false_positive", "False alarm"]]} />
        <FilterSelect label="Assigned to" value={assigned} onChange={setAssigned} options={[["", "Anyone"], ["me", `Me${c.mine ? ` (${c.mine})` : ""}`], ["none", "Nobody"]]} />
        </div>
        {filtered && <Button variant="ghost" onClick={() => { setAssigned(""); setTyped(""); setSearch(""); setStatus("active"); setPriority(""); setType(""); setCameraId(""); setVerification(""); }}>Reset</Button>}
      </Card>
      {error && <div className="mb-3"><Alert tone="critical">{error}</Alert></div>}

      <Card>
        {rows.length === 0 ? (
          <EmptyState icon={<Bell className="size-6" />} title={filtered ? "No alerts match these filters" : "No open alerts"}>
            {filtered ? "Try other filters." : <>Alerts appear here with a photo and the reason.{can("cameras.manage") && <> If you expected one, open <Link href="/app/ai" className="underline">AI detection</Link> and press &ldquo;Check all cameras&rdquo;.</>}</>}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-ink-700/60">
            {rows.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-4 px-4 py-3 hover:bg-ink-800/50">
                <Link href={`/app/alerts/${a.id}`} className="flex min-w-0 flex-1 items-start gap-3 max-sm:basis-full sm:items-center sm:gap-4">
                  <div className="aspect-video w-28 shrink-0 sm:w-48 overflow-hidden rounded-md bg-ink-900">
                    {a.snapshot_url ? <img src={a.snapshot_url} alt={`Snapshot: ${a.title}`} loading="lazy" className="size-full object-cover" />
                      : <div className="flex size-full items-center justify-center text-ink-500"><ImageOff className="size-4" aria-label="No snapshot" /></div>}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <PriorityBadge priority={a.priority} /><AlertStatusBadge status={a.status} /><VerificationBadge verification={a.verification} />
                      {a.escalated_at && ["open", "notified"].includes(a.status) && <Badge tone="critical">Escalated</Badge>}
                    </div>
                    <div className="mt-1 text-sm font-medium text-ink-100 max-sm:line-clamp-2 sm:truncate">{a.title}</div>
                    {a.description && <div className="mt-0.5 line-clamp-2 text-xs text-ink-200"><span className="font-medium">Reason:</span> {a.description}</div>}
                    <div className="mt-0.5 truncate text-xs text-ink-400">
                      {alertRef(a.id)} · {a.camera_name}{a.branch_name ? ` · ${a.branch_name}` : ""} · {dateTime(a.first_seen_at)}{a.assigned_name ? ` · Assigned to ${a.assigned_name}` : ""}
                      {a.event_count > 1 ? ` · ${a.event_count} detections, last ${relative(a.last_seen_at)}` : ""}
                    </div>
                  </div>
                </Link>
                {data.canManage && ["open", "notified"].includes(a.status) && (
                  <div className="flex gap-1 max-sm:w-full">
                    <Button className="max-sm:flex-1" variant="secondary" disabled={busy === a.id} onClick={() => act(a.id, "acknowledge")}>Acknowledge</Button>
                    <Button variant="ghost" disabled={busy === a.id} onClick={() => act(a.id, "false_positive")} title="Mark as false alarm and close">False alarm</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {next && <div className="border-t border-ink-700 p-3 text-center"><Button variant="ghost" onClick={loadMore}>Load older alerts</Button></div>}
      </Card>
    </>
  );
}

function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label className="block min-w-0 sm:min-w-36">
      <span className="mb-1 block text-[11px] font-medium text-ink-300">{label}</span>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
    </label>
  );
}
