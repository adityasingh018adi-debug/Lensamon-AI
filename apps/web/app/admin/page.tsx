"use client";
import Link from "next/link";
import { AlertTriangle, Building2, Camera, CircleDollarSign, Cpu, HardDrive, Inbox, ScanEye, Wifi, WifiOff } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { ClientMap } from "./ClientMap";
import { RenewPlan } from "./clients/RenewPlan";
import { bytes, date, daysUntil, humanize, num, relative, rupees } from "@/lib/format";
import { Alert, Badge, Card, CardHeader, EmptyState, PageHeader, Spinner, Stat, SubscriptionBadge, Table, Td, Th } from "@/components/ui";

type Overview = {
  clients: { total: number; suspended: number; deleted: number };
  subscriptions: { active: number; trial: number; expired: number; past_due: number; mrr_paise: number; arr_paise: number };
  cameras: { total: number; online: number; offline: number; unstable: number; not_configured: number; ai_enabled: number };
  aiEvents: { last_24h: number; last_30d: number };
  payments: { collected_30d_paise: number; pending: number; failed_30d: number };
  usage: { storage_bytes: number; ai_frames_30d: number };
  expiring: { id: string; name: string; plan_name: string; effective_status: string; current_period_end: string }[];
  topUsage: { id: string; name: string; cameras: number; camera_limit: number | null }[];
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
      <PageHeader title="Platform overview" description="Live figures from the database." />
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat href="/admin/clients" label="Clients" value={num(o.clients.total)} icon={<Building2 className="size-4" />} sub={`${o.clients.suspended} suspended`} />
        <Stat label="Active subscriptions" value={num(o.subscriptions.active)} sub={`${o.subscriptions.trial} on trial · ${o.subscriptions.expired} expired`} />
        <Stat label="Monthly recurring revenue" value={rupees(o.subscriptions.mrr_paise)} icon={<CircleDollarSign className="size-4" />} sub={`ARR ${rupees(o.subscriptions.arr_paise)}`} />
        <Stat href="/admin/payments" label="Collected (30 days)" value={rupees(o.payments.collected_30d_paise)} sub={`${o.payments.pending} pending · ${o.payments.failed_30d} failed`} />
        <Stat label="Connected cameras" value={num(o.cameras.total)} icon={<Camera className="size-4" />} sub={`${o.cameras.ai_enabled} with AI enabled`} />
        <Stat label="Online" value={num(o.cameras.online)} icon={<Wifi className="size-4" />} tone="good" sub={`${o.cameras.unstable} unstable`} />
        <Stat label="Offline" value={num(o.cameras.offline)} icon={<WifiOff className="size-4" />} tone={o.cameras.offline ? "critical" : undefined} sub={`${o.cameras.not_configured} not configured`} />
        <Stat label="AI events" value={num(o.aiEvents.last_30d)} icon={<ScanEye className="size-4" />} sub={`${o.aiEvents.last_24h} in last 24 h`} />
      </div>

      <ClientMap />

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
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
          <CardHeader title="Platform health" description="Live dependency checks." action={<Link href="/admin/system" className="whitespace-nowrap text-xs text-accent-300">System status →</Link>} />
          <ul className="divide-y divide-ink-700/60 text-sm">
            {[
              ["API", health ? "ok" : "checking"],
              ["Database", health?.checks.database ?? "checking"],
              ["Redis (queue & rate limits)", health?.checks.redis ?? "checking"],
              ["Video gateway (MediaMTX)", health?.checks.media_gateway ?? "checking"],
              ["AI inference service", health?.checks.ai_service ?? "checking"],
              ["Object storage (evidence)", health?.checks.object_storage ?? "checking"],
              ["Email delivery (SMTP)", health?.checks.email ?? "checking"],
            ].map(([k, v]) => (
              <li key={k} className="flex items-center justify-between px-5 py-2.5">
                <span className="text-ink-200">{k}</span>
                <Badge tone={v === "ok" ? "good" : v === "down" ? "critical" : "neutral"} dot>{v === "ok" ? "Healthy" : v === "down" ? "Down" : v === "checking" ? "Checking" : v === "unknown" ? "On (not checked)" : "Not set up"}</Badge>
              </li>
            ))}
          </ul>
          <p className="border-t border-ink-700 px-5 py-3 text-xs text-ink-400">AI is checked through AI_SERVICE_URL when set; email is checked by connecting to the SMTP server (cached 5 minutes).</p>
        </Card>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader title="Largest clients by cameras" />
          {o.topUsage.length === 0 ? <EmptyState title="No clients yet" /> : (
            <ul className="divide-y divide-ink-700/60 text-sm">
              {o.topUsage.map((t) => (
                <li key={t.id} className="flex items-center justify-between px-5 py-2.5">
                  <Link href={`/admin/clients/${t.id}`} className="truncate text-ink-100 hover:text-accent-300">{t.name}</Link>
                  <span className="tabular-nums text-ink-300">{t.cameras} / {t.camera_limit ?? "—"}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Usage" description="Storage and AI processing across all clients." />
          <ul className="divide-y divide-ink-700/60 text-sm">
            <li className="flex items-center justify-between px-5 py-3"><span className="flex items-center gap-2 text-ink-200"><HardDrive className="size-4 text-ink-400" />Evidence storage</span><span className="tabular-nums">{bytes(o.usage.storage_bytes)}</span></li>
            <li className="flex items-center justify-between px-5 py-3"><span className="flex items-center gap-2 text-ink-200"><Cpu className="size-4 text-ink-400" />AI frames (30 days)</span><span className="tabular-nums">{num(o.usage.ai_frames_30d)}</span></li>
            <li className="flex items-center justify-between px-5 py-3"><span className="flex items-center gap-2 text-ink-200"><Inbox className="size-4 text-ink-400" />New demo requests</span>
              <Link href="/admin/requests" className="tabular-nums text-accent-300">{o.demoRequests.new}</Link></li>
            {o.subscriptions.past_due > 0 && <li className="flex items-center gap-2 px-5 py-3 text-warning"><AlertTriangle className="size-4" />{o.subscriptions.past_due} subscriptions past due</li>}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Recent activity" action={<Link href="/admin/audit" className="text-xs text-accent-300">Audit log →</Link>} />
          <ul className="divide-y divide-ink-700/60 text-sm">
            {o.activity.map((a, i) => (
              <li key={i} className="px-5 py-2.5">
                <div className="text-ink-100">{humanize(a.action.split(".").slice(1).join(" "))}</div>
                <div className="text-xs text-ink-400">{a.actor_name ?? "System"}{a.tenant_name ? ` · ${a.tenant_name}` : ""} · {relative(a.created_at)}</div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
