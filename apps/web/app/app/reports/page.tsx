"use client";
import { useApi } from "@/lib/useApi";
import { Alert, PageHeader, Spinner } from "@/components/ui";
import { ExportButtons, FilterBar, SummaryView, queryString, useFilters, useReportQuery, type Summary } from "@/components/reports";
import { useSession } from "@/lib/session";

export default function ReportsPage() {
  const { me } = useSession();
  const filters = useFilters();
  const state = useReportQuery(filters.data?.today);
  const qs = state.q ? queryString(state.q) : null;
  const { data: s, error, loading } = useApi<Summary>(qs ? `/tenant/reports/summary?${qs}` : null);
  const viewer = me.user.role === "client_viewer";
  return (
    <>
      <PageHeader title="Analytics and reports" description={viewer ? "Alerts, uptime and AI activity for the cameras shared with you." : "Alerts, camera uptime and AI activity across your company."} />
      {filters.error && <Alert tone="critical">{filters.error}</Alert>}
      {filters.data && <FilterBar state={state} filters={filters.data} />}
      {error && <div className="mb-4"><Alert tone="critical">{error}</Alert></div>}
      {!s || (loading && !s) ? (!error && <Spinner />) : (
        <div className="space-y-5">
          <SummaryView s={s} />
          {qs && <ExportButtons q={qs} datasets={[
            { key: "summary", label: "Monitoring summary (figures, daily, branches, cameras)" },
            { key: "alerts", label: "Alert log (every alert in the period)" },
            { key: "cameras", label: "Camera uptime and activity" },
          ]} />}
        </div>
      )}
    </>
  );
}
