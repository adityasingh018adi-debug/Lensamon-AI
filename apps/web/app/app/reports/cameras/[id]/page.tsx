"use client";
import Link from "next/link";
import { use, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { dateTime, humanize } from "@/lib/format";
import { Alert, Card, CardHeader, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";
import { CameraStatusBadge } from "@/components/camera";
import { ExportButtons, FilterBar, SummaryView, queryString, useFilters, useReportQuery, type Summary } from "@/components/reports";

type Timeline = {
  camera: { id: string; name: string; location: string | null; status: string; protocol: string; connection_mode: string; manufacturer: string | null; model: string | null; ai_enabled: boolean; created_at: string; last_connected_at: string | null; deleted_at: string | null; branch_id: string; branch: string };
  episodes: { started_at: string; ended_at: string | null; status: string; error_code: string | null; error_message: string | null }[];
  rawRetentionDays: number;
};

function duration(from: string, to: string) {
  const ms = new Date(to).getTime() - new Date(from).getTime();
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} days ${h % 24} h`;
}

/** Camera history: report scoped to one camera plus its status changes (404 if not in scope). */
export default function CameraHistory({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const filters = useFilters();
  const state = useReportQuery(filters.data?.today, { cameraId: id });
  const qs = state.q ? queryString(state.q) : null;
  const { data: s, error } = useApi<Summary>(qs ? `/tenant/reports/summary?${qs}` : null);
  const { data: tl } = useApi<Timeline>(qs ? `/tenant/reports/cameras/${id}/timeline?${qs}` : null);
  const cam = tl?.camera;
  const [shown, setShown] = useState(25);
  return (
    <>
      <Link href="/app/reports" className="no-print mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Reports</Link>
      <PageHeader title={cam ? `${cam.name}: history` : "Camera history"}
        description={cam ? <span className="inline-flex flex-wrap items-center gap-2">{cam.branch}{cam.location ? ` · ${cam.location}` : ""} · <CameraStatusBadge status={cam.status} /> · added {dateTime(cam.created_at)}</span> : undefined} />
      {filters.data && <FilterBar state={state} filters={filters.data} showBranch={false} showCamera={false} />}
      {error && <Alert tone="critical">{error}</Alert>}
      {!s ? (!error && <Spinner />) : (
        <div className="space-y-4">
          <SummaryView s={s} hideCameras branchLinks={false} hideUsage />
          <Card>
            <CardHeader title="Status changes" description={`From health checks, which are kept for ${tl?.rawRetentionDays ?? 30} days. Newest first.`} />
            {!tl ? <div className="p-5"><Spinner /></div> : tl.episodes.length === 0 ? (
              <p className="px-5 py-6 text-sm text-ink-400">No health checks for this camera in the period.</p>
            ) : (
              <Table stack>
                <thead><tr><Th>From</Th><Th>Until</Th><Th>Status</Th><Th>Lasted</Th><Th>Detail</Th></tr></thead>
                <tbody>
                  {tl.episodes.slice(0, shown).map((e) => (
                    <tr key={e.started_at} className="border-t border-ink-700/60">
                      <Td label="From" className="whitespace-nowrap">{dateTime(e.started_at)}</Td>
                      <Td label="Until" className="whitespace-nowrap text-ink-300">{e.ended_at ? dateTime(e.ended_at) : "Latest status"}</Td>
                      <Td label="Status"><CameraStatusBadge status={e.status} /></Td>
                      <Td label="Lasted" className="whitespace-nowrap tabular-nums">{e.ended_at ? duration(e.started_at, e.ended_at) : "—"}</Td>
                      <Td label="Detail" className="text-xs text-ink-300">{e.error_code ? humanize(e.error_code) : ""}{e.error_message ? ` · ${e.error_message}` : ""}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {tl && tl.episodes.length > shown && (
              <div className="border-t border-ink-700 px-5 py-3 text-center">
                <button type="button" className="text-sm text-accent-300 hover:underline" onClick={() => setShown((n) => n + 50)}>
                  Show more ({tl.episodes.length - shown} older)
                </button>
              </div>
            )}
          </Card>
          {qs && <ExportButtons q={qs} datasets={[{ key: "summary", label: "Camera summary" }, { key: "alerts", label: "Alert log" }]} />}
        </div>
      )}
    </>
  );
}
