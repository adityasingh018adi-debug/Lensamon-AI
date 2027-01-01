"use client";
import Link from "next/link";
import { BadgeCheck, Building2, Camera, CircleDollarSign, Receipt, ScanEye } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { ClientMap } from "./ClientMap";
import { RenewPlan } from "./clients/RenewPlan";
import { actionWords, date, daysUntil, num, relative, rupees } from "@/lib/format";
import { Alert, Badge, Card, CardHeader, EmptyState, PageHeader, Spinner, Stat, SubscriptionBadge, Table, Td, Th } from "@/components/ui";

type Overview = {
  clients: { total: number; suspended: number; deleted: number };
  subscriptions: { active: number; trial: number; expired: number; past_due: number; mrr_paise: number; arr_paise: number };
  cameras: { total: number; online: number; offline: number; unstable: number; not_configured: number; ai_enabled: number };
  aiEvents: { last_24h: number; last_30d: number };
  payments: { collected_30d_paise: number; pending: number; failed_30d: number };
  expiring: { id: string; name: string; plan_name: string; effective_status: string; current_period_end: string }[];
  activity: { action: string; created_at: string; tenant_name: string | null; actor_name: string | null }[];
  demoRequests: { new: number };
};
type Health = { status: string; checks: Record<string, string> };

export default function AdminOverview() {
  const { data: o, error, reload } = useApi<Overview>("/platform/overview");
  const { data: health } = useApi<Health>("/health");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!o) return <Spinner />;

  return (
    <>
      <PageHeader title="Platform overview" />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-6">
        <Stat href="/admin/clients" label="Clients" value={num(o.clients.total)} icon={<Building2 className="size-4" />} sub={o.demoRequests.new ? `${o.demoRequests.new} new demo request${o.demoRequests.new === 1 ? "" : "s"}` : `${o.clients.suspended} suspended`} />
        <Stat label="Active plans" value={num(o.subscriptions.active)} icon={<BadgeCheck className="size-4" />} tone={o.subscriptions.past_due ? "warning" : undefined}
          sub={`${o.subscriptions.trial} on trial · ${o.subscriptions.past_due ? `${o.subscriptions.past_due} past due` : `${o.subscriptions.expired} expired`}`} />
        <Stat label="Monthly income" value={rupees(o.subscriptions.mrr_paise)} icon={<CircleDollarSign className="size-4" />} sub={`${rupees(o.subscriptions.arr_paise)} per year`} />
        <Stat href="/admin/payments" label="Received" value={rupees(o.payments.collected_30d_paise)} icon={<Receipt className="size-4" />} sub={`in 30 days · ${o.payments.failed_30d ? `${o.payments.failed_30d} failed` : `${o.payments.pending} pending`}`} />
        <Stat label="Cameras online" value={<>{num(o.cameras.online)}<span className="text-base font-medium text-ink-400">/{num(o.cameras.total)}</span></>} icon={<Camera className="size-4" />} tone={o.cameras.offline ? "critical" : "good"}
          sub={[o.cameras.offline && `${o.cameras.offline} offline`, o.cameras.unstable && `${o.cameras.unstable} unstable`, o.cameras.not_configured && `${o.cameras.not_configured} not set up`].filter(Boolean).join(" · ") || "All working"} />
        <Stat label="AI events" value={num(o.aiEvents.last_30d)} icon={<ScanEye className="size-4" />} sub={`in 30 days · ${o.aiEvents.last_24h} in 24 h`} />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <ClientMap />
        <Card>
          <CardHeader title="Platform health" action={<Link href="/admin/system" className="whitespace-nowrap text-xs text-accent-300">System status →</Link>} />
          <ul className="divide-y divide-ink-700/60 text-sm">
            {[
              ["Website and API", health ? "ok" : "checking"],
              ["Database", health?.checks.database ?? "checking"],
              ["Queue", health?.checks.redis ?? "checking"],
              ["Video", health?.checks.media_gateway ?? "checking"],
              ["AI", health?.checks.ai_service ?? "checking"],
              ["Photo storage", health?.checks.object_storage ?? "checking"],
              ["Email", health?.checks.email ?? "checking"],
            ].map(([k, v]) => (
              <li key={k} className="flex items-center justify-between px-5 py-2.5">
                <span className="text-ink-200">{k}</span>
                <Badge tone={v === "ok" ? "good" : v === "down" ? "critical" : "neutral"} dot>{v === "ok" ? "Healthy" : v === "down" ? "Down" : v === "checking" ? "Checking" : v === "unknown" ? "On (not checked)" : "Not set up"}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="mt-4 grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Renewals due in 14 days" description="Trials and subscriptions ending soon, including any already lapsed." action={<Link href="/admin/clients" className="whitespace-nowrap text-xs text-accent-300">All clients →</Link>} />
          {o.expiring.length === 0 ? <EmptyState title="No renewals due in the next 14 days" /> : (
            <Table stack>
              <thead><tr><Th>Client</Th><Th>Plan</Th><Th>Status</Th><Th>Ends</Th><Th className="relative"><span className="sr-only">Renew</span></Th></tr></thead>
              <tbody>
                {o.expiring.map((e) => {
                  const d = daysUntil(e.current_period_end);
                  return (
                    <tr key={e.id}>
                      <Td><Link href={`/admin/clients/${e.id}`} className="font-medium text-ink-100 hover:text-accent-300">{e.name}</Link></Td>
                      <Td label="Plan">{e.plan_name}</Td>
                      <Td label="Status"><SubscriptionBadge status={e.effective_status} /></Td>
                      <Td label="Ends" className={d < 0 ? "text-critical" : d <= 3 ? "text-warning" : ""}><span>{date(e.current_period_end)} <span className="text-xs text-ink-400">({d < 0 ? `${-d} d ago` : `in ${d} d`})</span></span></Td>
                      <Td><div className="flex sm:justify-end"><RenewPlan tenantId={e.id} name={e.name} status={e.effective_status} onDone={reload} /></div></Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader title="Recent activity" action={<Link href="/admin/audit" className="text-xs text-accent-300">Audit log →</Link>} />
          <ul className="divide-y divide-ink-700/60 text-sm">
            {o.activity.slice(0, 6).map((a, i) => (
              <li key={i} className="px-5 py-2.5">
                <div className="text-ink-100">{actionWords(a.action)}</div>
                <div className="text-xs text-ink-400">{a.actor_name ?? "System"}{a.tenant_name ? ` · ${a.tenant_name}` : ""} · {relative(a.created_at)}</div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
