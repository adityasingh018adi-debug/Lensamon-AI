"use client";
/**
 * Shared pieces of the client report pages: period / branch / camera filters, export buttons,
 * and the summary view (key figures, daily charts with a table view, branch and camera tables).
 * Everything shown comes from /api/tenant/reports, which already applies tenant and viewer scope.
 */
import Link from "next/link";
import { useMemo, useState } from "react";
import { Download, FileSpreadsheet, FileText, Table2 } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { bytes, dateTime, num, relative } from "@/lib/format";
import { Card, CardHeader, Field, Input, Select, Stat, Table, Td, Th, cx } from "@/components/ui";
import { BarChart, HBarList, PercentLine } from "@/components/charts";
import { CameraStatusBadge } from "@/components/camera";

export type Daily = { day: string; alerts: number; critical: number; high: number; medium: number; low: number; ai_events: number; outages: number; checks: number; uptime_pct: number | null };
export type CameraRow = { id: string; name: string; location: string | null; branch_id: string; branch: string; status: string; ai_enabled: boolean; deleted: boolean; last_connected_at: string | null; checks: number; outages: number; ai_events: number; uptime_pct: number | null; alerts: number; critical: number };
export type Summary = {
  range: { from: string; to: string; days: number };
  scope: string;
  totals: { alerts: number; critical: number; high: number; medium: number; low: number; acknowledged: number; resolved: number; confirmed: number; false_positive: number; median_ack_minutes: number | null; checks: number; online: number; outages: number; ai_events: number; uptime_pct: number | null; cameras: number };
  daily: Daily[];
  byType: { detection_type: string; alerts: number; critical: number }[];
  byBranch: { id: string; name: string; cameras: number; alerts: number; critical: number; outages: number; uptime_pct: number | null }[];
  cameras: CameraRow[];
  usage: null | { ai_frames: number; ai_events: number; notifications_sent: number; cameras_connected_peak: number; storage_bytes_latest: number };
  rollupUpdatedAt: string | null;
};
export type Filters = { branches: { id: string; name: string }[]; cameras: { id: string; name: string; branch_id: string }[]; today: string; maxRangeDays: number };

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
export const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });
const longDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v.toFixed(v >= 99.95 || v === 0 ? 0 : 1)}%`);
const titleCase = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

const PRESETS = [
  { key: "7", label: "Last 7 days", days: 7 },
  { key: "30", label: "Last 30 days", days: 30 },
  { key: "90", label: "Last 90 days", days: 90 },
  { key: "365", label: "Last 12 months", days: 365 },
] as const;

export type ReportQuery = { from: string; to: string; branchId: string; cameraId: string };

/** Period, branch and camera state. `fixed` locks branch/camera for history pages. */
export function useReportQuery(today: string | undefined, fixed: Partial<Pick<ReportQuery, "branchId" | "cameraId">> = {}) {
  const [preset, setPreset] = useState<string>("30");
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null);
  const [branchId, setBranchId] = useState(fixed.branchId ?? "");
  const [cameraId, setCameraId] = useState(fixed.cameraId ?? "");
  const q = useMemo<ReportQuery | null>(() => {
    if (!today) return null;
    const days = PRESETS.find((p) => p.key === preset)?.days;
    const range = preset === "custom" && custom ? custom : { from: addDays(today, -((days ?? 30) - 1)), to: today };
    return { ...range, branchId: fixed.branchId ?? branchId, cameraId: fixed.cameraId ?? cameraId };
  }, [today, preset, custom, branchId, cameraId, fixed.branchId, fixed.cameraId]);
  return { q, preset, setPreset, custom, setCustom, setBranchId, setCameraId };
}

export const queryString = (q: ReportQuery) => {
  const p = new URLSearchParams({ from: q.from, to: q.to });
  if (q.branchId) p.set("branchId", q.branchId);
  if (q.cameraId) p.set("cameraId", q.cameraId);
  return p.toString();
};

export function FilterBar({ state, filters, showBranch = true, showCamera = true }: {
  state: ReturnType<typeof useReportQuery>; filters: Filters; showBranch?: boolean; showCamera?: boolean;
}) {
  const { q, preset, setPreset, custom, setCustom, setBranchId, setCameraId } = state;
  if (!q) return null;
  const cams = filters.cameras.filter((c) => !q.branchId || c.branch_id === q.branchId);
  return (
    <div className="no-print mb-5 flex flex-wrap items-end gap-3">
      <div className="w-44">
        <Field label="Period">
          <Select value={preset} onChange={(e) => { setPreset(e.target.value); if (e.target.value === "custom" && !custom) setCustom({ from: q.from, to: q.to }); }}>
            {PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            <option value="custom">Custom dates</option>
          </Select>
        </Field>
      </div>
      {preset === "custom" && custom && (
        <>
          <div className="w-40"><Field label="From"><Input type="date" value={custom.from} max={custom.to} onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })} /></Field></div>
          <div className="w-40"><Field label="To"><Input type="date" value={custom.to} min={custom.from} max={filters.today} onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })} /></Field></div>
        </>
      )}
      {showBranch && (
        <div className="w-52">
          <Field label="Branch">
            <Select value={q.branchId} onChange={(e) => { setBranchId(e.target.value); setCameraId(""); }}>
              <option value="">All branches</option>
              {filters.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        </div>
      )}
      {showCamera && (
        <div className="w-56">
          <Field label="Camera">
            <Select value={q.cameraId} onChange={(e) => setCameraId(e.target.value)}>
              <option value="">All cameras</option>
              {cams.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        </div>
      )}
    </div>
  );
}

const FORMATS = [
  { f: "pdf", label: "PDF", icon: FileText },
  { f: "xlsx", label: "Excel", icon: FileSpreadsheet },
  { f: "csv", label: "CSV", icon: Table2 },
] as const;

/** Plain download links: the browser sends the session cookie; exports are GET, rate limited and audited. */
export function ExportButtons({ base = "/api/tenant/reports/export", q, datasets }: {
  base?: string; q: string; datasets: { key: string; label: string }[];
}) {
  return (
    <Card className="no-print">
      <CardHeader title="Download" description="Files use India time. PDF uses a Latin-only font, so names in other scripts show as “?” there; Excel and CSV keep them." />
      <div className="divide-y divide-ink-700">
        {datasets.map((d) => (
          <div key={d.key} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
            <span className="text-sm text-ink-200">{d.label}</span>
            <div className="flex gap-2">
              {FORMATS.map(({ f, label, icon: Icon }) => (
                <a key={f} href={`${base}?${d.key ? `dataset=${d.key}&` : ""}format=${f}&${q}`} download
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink-600 bg-ink-800 px-2.5 text-xs font-medium text-ink-100 hover:border-ink-400 hover:bg-ink-750"
                  aria-label={`Download ${d.label} as ${label}`}>
                  <Icon className="size-3.5" /> {label}
                </a>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function DailyTable({ rows }: { rows: Daily[] }) {
  return (
    <Table>
      <thead><tr><Th>Date</Th><Th className="text-right">Alerts</Th><Th className="text-right">Critical</Th><Th className="text-right">High</Th><Th className="text-right">Medium</Th><Th className="text-right">Low</Th><Th className="text-right">AI events</Th><Th className="text-right">Outages</Th><Th className="text-right">Uptime</Th></tr></thead>
      <tbody>
        {[...rows].reverse().map((d) => (
          <tr key={d.day} className="border-t border-ink-700/60">
            <Td>{longDay(d.day)}</Td>
            {[d.alerts, d.critical, d.high, d.medium, d.low, d.ai_events, d.outages].map((v, i) => <Td key={i} className="text-right tabular-nums">{num(v)}</Td>)}
            <Td className="text-right tabular-nums">{pct(d.uptime_pct)}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function ChartCard({ title, description, children, table }: { title: string; description?: string; children: React.ReactNode; table?: React.ReactNode }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <Card>
      <CardHeader title={title} description={description} action={table ? (
        <button type="button" onClick={() => setAsTable((v) => !v)} className="no-print rounded-md px-2 py-1 text-xs text-ink-300 hover:bg-ink-750 hover:text-strong" aria-pressed={asTable}>
          {asTable ? "Show chart" : "Show table"}
        </button>
      ) : undefined} />
      <div className={cx("p-5", asTable && "max-h-80 overflow-y-auto")}>{asTable ? table : children}</div>
    </Card>
  );
}

export function SummaryView({ s, cameraLinks = true, branchLinks = true, hideCameras = false, hideUsage = false }: { s: Summary; cameraLinks?: boolean; branchLinks?: boolean; hideCameras?: boolean; hideUsage?: boolean }) {
  const t = s.totals;
  const verified = t.confirmed + t.false_positive;
  const alertsData = s.daily.map((d) => ({
    label: shortDay(d.day), value: d.alerts,
    hint: `${longDay(d.day)} · ${d.critical} critical, ${d.high} high, ${d.medium} medium, ${d.low} low`,
  }));
  const eventsData = s.daily.map((d) => ({ label: shortDay(d.day), value: d.ai_events, hint: longDay(d.day) }));
  const uptimeData = s.daily.map((d) => ({ label: shortDay(d.day), value: d.uptime_pct, hint: `${longDay(d.day)} · ${num(d.checks)} checks, ${d.outages} outages` }));
  const table = <DailyTable rows={s.daily} />;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Alerts" value={num(t.alerts)} sub={`${num(t.critical)} critical · ${num(t.high)} high`} tone={t.critical ? "critical" : undefined} />
        <Stat label="Camera uptime" value={pct(t.uptime_pct)} sub={t.checks ? `${num(t.checks)} health checks` : "No health checks yet"} />
        <Stat label="Outages" value={num(t.outages)} sub="times a camera went offline" tone={t.outages ? "warning" : undefined} />
        <Stat label="AI events" value={num(t.ai_events)} sub={`${num(t.cameras)} camera${t.cameras === 1 ? "" : "s"} in scope`} />
        <Stat label="Median time to acknowledge" value={t.median_ack_minutes === null ? "—" : `${t.median_ack_minutes} min`} sub={`${num(t.acknowledged)} of ${num(t.alerts)} acknowledged`} />
        <Stat label="False alarms" value={verified ? `${num(t.false_positive)} / ${num(verified)}` : "—"} sub={verified ? "of alerts reviewed" : "No alerts reviewed"} />
      </div>
      <p className="text-xs text-ink-400">
        {s.scope} · Uptime is the share of health checks that found a camera online.{" "}
        {s.rollupUpdatedAt ? <>Health and AI figures updated {relative(s.rollupUpdatedAt)} (every 10 minutes).</> : "Health and AI figures appear after the first rollup (every 10 minutes)."}
      </p>

      <div className="grid gap-5 xl:grid-cols-2">
        <ChartCard title="Alerts per day" description="Hover a bar for the priority breakdown." table={table}>
          <BarChart data={alertsData} unit="alerts" label="Alerts per day" empty="No alerts in this period." />
        </ChartCard>
        <ChartCard title="Camera uptime per day" description="Days without health checks are left blank." table={table}>
          <PercentLine data={uptimeData} label="Camera uptime per day" empty="No health checks in this period. Uptime appears once cameras are checked." />
        </ChartCard>
        <ChartCard title="AI events per day" table={table}>
          <BarChart data={eventsData} unit="AI events" label="AI events per day" empty="No AI events in this period." />
        </ChartCard>
        <ChartCard title="Alerts by type">
          <HBarList data={s.byType.map((b) => ({ label: titleCase(b.detection_type), value: b.alerts }))} unit="alerts" empty="No alerts in this period." />
        </ChartCard>
      </div>

      {s.usage && !hideUsage && (
        <Card>
          <CardHeader title="Usage" description="Whole company, for this period. Stream minutes are not measured." />
          <div className="grid grid-cols-2 gap-4 p-5 md:grid-cols-4">
            <Mini label="AI frames analysed" value={num(s.usage.ai_frames)} />
            <Mini label="Notifications sent" value={num(s.usage.notifications_sent)} />
            <Mini label="Peak cameras connected in a day" value={num(s.usage.cameras_connected_peak)} />
            <Mini label="Evidence storage (latest)" value={bytes(s.usage.storage_bytes_latest)} />
          </div>
        </Card>
      )}

      {s.byBranch.length > 1 && (
        <Card>
          <CardHeader title="Branches" />
          <Table>
            <thead><tr><Th>Branch</Th><Th className="text-right">Cameras</Th><Th className="text-right">Alerts</Th><Th className="text-right">Critical</Th><Th className="text-right">Outages</Th><Th className="text-right">Uptime</Th></tr></thead>
            <tbody>
              {s.byBranch.map((b) => (
                <tr key={b.id} className="border-t border-ink-700/60">
                  <Td>{branchLinks ? <Link className="text-accent-300 hover:underline" href={`/app/reports/branches/${b.id}`}>{b.name}</Link> : b.name}</Td>
                  <Td className="text-right tabular-nums">{num(b.cameras)}</Td>
                  <Td className="text-right tabular-nums">{num(b.alerts)}</Td>
                  <Td className="text-right tabular-nums">{num(b.critical)}</Td>
                  <Td className="text-right tabular-nums">{num(b.outages)}</Td>
                  <Td className="text-right tabular-nums">{pct(b.uptime_pct)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}

      {!hideCameras && (
        <Card>
          <CardHeader title="Cameras" description="Removed cameras are listed when they had activity in the period." />
          {s.cameras.length === 0 ? <p className="px-5 py-6 text-sm text-ink-400">No cameras in scope.</p> : (
            <Table>
              <thead><tr><Th>Camera</Th><Th>Branch</Th><Th>Status now</Th><Th className="text-right">Uptime</Th><Th className="text-right">Outages</Th><Th className="text-right">AI events</Th><Th className="text-right">Alerts</Th><Th>Last connected</Th></tr></thead>
              <tbody>
                {s.cameras.map((c) => (
                  <tr key={c.id} className="border-t border-ink-700/60">
                    <Td>{cameraLinks && !c.deleted ? <Link className="text-accent-300 hover:underline" href={`/app/reports/cameras/${c.id}`}>{c.name}</Link> : c.name}</Td>
                    <Td className="text-ink-300">{c.branch}</Td>
                    <Td>{c.deleted ? <span className="text-xs text-ink-400">Removed</span> : <CameraStatusBadge status={c.status} />}</Td>
                    <Td className="text-right tabular-nums">{pct(c.uptime_pct)}</Td>
                    <Td className="text-right tabular-nums">{num(c.outages)}</Td>
                    <Td className="text-right tabular-nums">{num(c.ai_events)}</Td>
                    <Td className="text-right tabular-nums">{num(c.alerts)}{c.critical ? <span className="ml-1 text-xs text-critical">({c.critical} critical)</span> : null}</Td>
                    <Td className="text-ink-300">{c.last_connected_at ? dateTime(c.last_connected_at) : "Never"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}
    </div>
  );
}

function Mini({ label, value }: { label: string; value: string }) {
  return <div><div className="text-xs text-ink-400">{label}</div><div className="mt-1 text-lg font-semibold tabular-nums text-ink-100">{value}</div></div>;
}

/** Loads the filter options (branches/cameras in scope) once. */
export function useFilters() {
  return useApi<Filters>("/tenant/reports/filters");
}

export { Download };
