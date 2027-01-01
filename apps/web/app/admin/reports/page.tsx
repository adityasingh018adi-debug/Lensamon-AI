"use client";
import Link from "next/link";
import { useApi } from "@/lib/useApi";
import { bytes, num, rupees } from "@/lib/format";
import { Alert, Card, CardHeader, PageHeader, Spinner, Stat, SubscriptionBadge, Table, Td, Th } from "@/components/ui";
import { BarChart } from "@/components/charts";
import { ExportButtons, FilterBar, shortDay, useReportQuery } from "@/components/reports";

type P = {
  range: { from: string; to: string };
  revenue: { gross_paise: number; refunded_paise: number; net_paise: number; payments: number; failed: number };
  revenueDaily: { day: string; net_paise: number; payments: number }[];
  tenants: { total: number; new_in_range: number; active: number; trialing: number; past_due: number; inactive: number };
  support: { opened: number; resolved: number; open_now: number; awaiting_staff: number; median_first_response_hours: number | null };
  tenantRows: { id: string; name: string; plan_name: string | null; status: string | null; cameras: number; camera_limit: number | null; cameras_connected_peak: number; ai_frames: number; ai_events: number; alerts: number; notifications_sent: number; storage_bytes: number; net_paise: number; open_tickets: number }[];
};

const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

export default function PlatformReports() {
  const state = useReportQuery(istToday());
  const qs = state.q ? new URLSearchParams({ from: state.q.from, to: state.q.to }).toString() : null;
  const { data: p, error } = useApi<P>(qs ? `/platform/reports/summary?${qs}` : null);
  return (
    <>
      <PageHeader title="Platform reports" description="Revenue, clients, usage and support across Lensmon AI. Amounts include GST." />
      <FilterBar state={state} filters={{ branches: [], cameras: [], today: istToday(), maxRangeDays: 366 }} showBranch={false} showCamera={false} />
      {error && <Alert tone="critical">{error}</Alert>}
      {!p ? (!error && <Spinner />) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
            <Stat label="Net received" value={rupees(p.revenue.net_paise)} sub={`${num(p.revenue.payments)} payments · ${rupees(p.revenue.refunded_paise)} refunded`} />
            <Stat label="Failed payments" value={num(p.revenue.failed)} tone={p.revenue.failed ? "warning" : undefined} />
            <Stat label="Clients" value={num(p.tenants.total)} sub={`${num(p.tenants.new_in_range)} new in period`} />
            <Stat label="Paying now" value={num(p.tenants.active)} sub={`${p.tenants.trialing} trial · ${p.tenants.past_due} past due`} tone={p.tenants.past_due ? "warning" : undefined} />
            <Stat label="Open tickets" value={num(p.support.open_now)} sub={`${p.support.awaiting_staff} waiting on us`} tone={p.support.awaiting_staff ? "warning" : undefined} />
            <Stat label="Median first reply" value={p.support.median_first_response_hours === null ? "—" : `${p.support.median_first_response_hours} h`} sub={`${p.support.opened} opened · ${p.support.resolved} resolved`} />
          </div>
          <Card>
            <CardHeader title="Net received per day" description="Payments captured each day, minus refunds made on them so far (₹, incl. GST)." />
            <div className="p-5">
              <BarChart unit="₹ net" label="Net received per day" empty="No payments in this period."
                data={p.revenueDaily.map((d) => ({ label: shortDay(d.day), value: Math.round(d.net_paise / 100), hint: `${shortDay(d.day)} · ${d.payments} payment${d.payments === 1 ? "" : "s"}` }))} />
            </div>
          </Card>
          <Card>
            <CardHeader title="Clients" description="Usage in the period (from daily rollups) and the plan today." />
            <Table stack>
              <thead><tr><Th>Client</Th><Th>Plan</Th><Th className="text-right">Cameras</Th><Th className="text-right">AI frames</Th><Th className="text-right">AI events</Th><Th className="text-right">Alerts</Th><Th className="text-right">Emails</Th><Th className="text-right">Storage</Th><Th className="text-right">Net received</Th><Th className="text-right">Tickets</Th></tr></thead>
              <tbody>
                {p.tenantRows.map((t) => (
                  <tr key={t.id} className="border-t border-ink-700/60">
                    <Td><Link className="text-accent-300 hover:underline" href={`/admin/clients/${t.id}`}>{t.name}</Link></Td>
                    <Td label="Plan"><span className="mr-2 text-ink-300">{t.plan_name ?? "None"}</span><SubscriptionBadge status={t.status} /></Td>
                    <Td label="Cameras" className="text-right tabular-nums"><span>{t.cameras}{t.camera_limit ? <span className="text-ink-400"> / {t.camera_limit}</span> : null}</span></Td>
                    <Td label="AI frames" className="text-right tabular-nums">{num(t.ai_frames)}</Td>
                    <Td label="AI events" className="text-right tabular-nums">{num(t.ai_events)}</Td>
                    <Td label="Alerts" className="text-right tabular-nums">{num(t.alerts)}</Td>
                    <Td label="Emails" className="text-right tabular-nums">{num(t.notifications_sent)}</Td>
                    <Td label="Storage" className="text-right tabular-nums">{bytes(t.storage_bytes)}</Td>
                    <Td label="Net received" className="text-right tabular-nums">{rupees(t.net_paise)}</Td>
                    <Td label="Tickets" className="text-right tabular-nums">{t.open_tickets ? <Link className="text-accent-300 hover:underline" href="/admin/support">{t.open_tickets}</Link> : 0}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
          {qs && <ExportButtons base="/api/platform/reports/export" q={qs} datasets={[{ key: "summary", label: "Platform report (figures, clients, revenue by day)" }]} />}
        </div>
      )}
    </>
  );
}
