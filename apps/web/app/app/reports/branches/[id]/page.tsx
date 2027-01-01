"use client";
import Link from "next/link";
import { use } from "react";
import { ArrowLeft } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { Alert, PageHeader, Spinner } from "@/components/ui";
import { ExportButtons, FilterBar, SummaryView, queryString, useFilters, useReportQuery, type Summary } from "@/components/reports";

/** Branch history: the report scoped to one branch (404 if outside the caller's scope). */
export default function BranchHistory({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const filters = useFilters();
  const state = useReportQuery(filters.data?.today, { branchId: id });
  const qs = state.q ? queryString(state.q) : null;
  const { data: s, error } = useApi<Summary>(qs ? `/tenant/reports/summary?${qs}` : null);
  const branch = filters.data?.branches.find((b) => b.id === id);
  const scoped = filters.data ? { ...filters.data, cameras: filters.data.cameras.filter((c) => c.branch_id === id) } : null;
  return (
    <>
      <Link href="/app/reports" className="no-print mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Reports</Link>
      <PageHeader title={branch ? `${branch.name}: history` : "Branch history"} description="Alerts, camera uptime and AI activity for this branch." />
      {scoped && <FilterBar state={state} filters={scoped} showBranch={false} />}
      {error && <Alert tone="critical">{error}</Alert>}
      {!s ? (!error && <Spinner />) : (
        <div className="space-y-4">
          <SummaryView s={s} branchLinks={false} hideUsage />
          {qs && <ExportButtons q={qs} datasets={[{ key: "summary", label: "Branch summary" }, { key: "alerts", label: "Alert log" }, { key: "cameras", label: "Camera uptime and activity" }]} />}
        </div>
      )}
    </>
  );
}
