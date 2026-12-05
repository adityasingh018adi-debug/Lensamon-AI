"use client";
import Link from "next/link";
import { AlertOctagon, Bell, Camera, Clock, Cpu, CreditCard, ScanEye, Wifi, WifiOff } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { date, daysUntil, humanize, num } from "@/lib/format";
import { Alert, Card, CardHeader, PageHeader, Spinner, Stat, SubscriptionBadge } from "@/components/ui";
import { BarChart, HBarList, PercentLine, StatusStack } from "@/components/charts";

type Overview = {
  cameras: { total: number; online: number; offline: number; unstable: number; not_configured: number; ai_enabled: number };
  alerts: { today: number; critical_open: number; pending: number; ai_events_today: number };
  subscription: null | { plan_name: string; status: string; camera_limit: number; current_period_end: string; trial_ends_at: string | null };
  usage: { ai_frames_30d: number };
  charts: {
    daily: { day: string; events: number }[];
    categories: { detection_type: string; events: number }[];
    branchHealth: { id: string; name: string; cameras: number; online: number; offline: number; unstable: number }[];
    uptime: { day: string; uptime_pct: number; checks: number }[];
  };
};

const shortDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });

export default function Dashboard() {
  const { me } = useSession();
  const { data: o, error } = useApi<Overview>("/tenant/overview");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!o) return <Spinner />;
  const s = o.subscription;
  const isViewer = me.user.role === "client_viewer";

  return (
    <>
      <PageHeader title={`Welcome, ${me.user.fullName.split(" ")[0]}`} description={isViewer ? "Showing the cameras you are authorised to view." : `${me.tenant?.name} at a glance.`} />

      {s && (s.status === "expired" || s.status === "suspended") && (
        <div className="mb-5"><Alert tone="critical">Your subscription has {s.status === "expired" ? "expired" : "been suspended"}. Camera monitoring will be paused. Contact Lensmon AI to renew; your data is kept.</Alert></div>
      )}
      {s && s.status === "trialing" && daysUntil(s.current_period_end) <= 5 && (
        <div className="mb-5"><Alert tone="warning">Your trial ends on {date(s.current_period_end)}. <Link className="underline" href="/app/subscription">View subscription</Link></Alert></div>
      )}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        <Stat label="Total cameras" value={num(o.cameras.total)} icon={<Camera className="size-4" />} sub={s ? `of ${s.camera_limit} on your plan` : undefined} />
        <Stat label="Online" value={num(o.cameras.online)} icon={<Wifi className="size-4" />} tone="good" sub={`${o.cameras.unstable} unstable`} />
        <Stat label="Offline" value={num(o.cameras.offline)} icon={<WifiOff className="size-4" />} tone={o.cameras.offline ? "critical" : undefined} sub={`${o.cameras.not_configured} not configured`} />
        <Stat label="AI-enabled cameras" value={num(o.cameras.ai_enabled)} icon={<ScanEye className="size-4" />} />
        <Stat label="AI events today" value={num(o.alerts.ai_events_today)} icon={<Cpu className="size-4" />} sub={`${num(o.usage.ai_frames_30d)} frames analysed (30 d)`} />
        <Stat label="Critical alerts" value={num(o.alerts.critical_open)} icon={<AlertOctagon className="size-4" />} tone={o.alerts.critical_open ? "critical" : undefined} sub="open" />
        <Stat label="Pending alerts" value={num(o.alerts.pending)} icon={<Bell className="size-4" />} tone={o.alerts.pending ? "warning" : undefined} sub="awaiting acknowledgement" />
        <Stat label="Alerts today" value={num(o.alerts.today)} icon={<Clock className="size-4" />} />
        {s && <Stat label="Subscription" value={<span className="text-lg">{s.plan_name}</span>} icon={<CreditCard className="size-4" />} sub={<span className="flex items-center gap-2"><SubscriptionBadge status={s.status} /> until {date(s.current_period_end)}</span>} />}
        {s && <Stat label="Camera usage" value={`${o.cameras.total} / ${s.camera_limit}`} sub={
          <div className="mt-1 h-1.5 rounded-full bg-ink-700"><div className="h-1.5 rounded-full bg-accent-500" style={{ width: `${Math.min(100, (o.cameras.total / Math.max(1, s.camera_limit)) * 100)}%` }} /></div>} />}
      </div>

      {o.cameras.total === 0 && (
        <div className="mt-6"><Alert tone="neutral">
          No cameras are connected yet.{" "}
          {me.user.role === "client_admin" ? <>Make sure your <Link href="/app/branches" className="underline">branches</Link> are set up, then add cameras on the <Link href="/app/cameras" className="underline">Cameras</Link> page. Cameras on a private site network connect through an <Link href="/app/cameras/edge" className="underline">Edge device</Link>.</>
            : <>Your administrator has not given you access to any cameras yet.</>}
        </Alert></div>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Daily AI detections" description="Last 14 days, India time." />
          <div className="p-5"><BarChart unit="events" data={o.charts.daily.map((d) => ({ label: shortDay(d.day), value: d.events, hint: date(d.day) }))}
            empty="No AI detections recorded in the last 14 days. Detections appear here once cameras with AI rules are connected." /></div>
        </Card>
        <Card>
          <CardHeader title="Camera uptime" description="Share of health checks that found cameras online, last 7 days." />
          <div className="p-5"><PercentLine data={o.charts.uptime.map((d) => ({ label: shortDay(d.day), value: d.uptime_pct, hint: `${date(d.day)} · ${d.checks} checks` }))}
            empty="No health checks recorded yet. Uptime is calculated from real camera checks once cameras are connected." /></div>
        </Card>
        <Card>
          <CardHeader title="Detection categories" description="Last 30 days." />
          <div className="p-5"><HBarList unit="events" data={o.charts.categories.map((c) => ({ label: humanize(c.detection_type), value: c.events }))}
            empty="No detections in the last 30 days." /></div>
        </Card>
        <Card>
          <CardHeader title="Branch camera health" description="Current status of cameras in each branch." />
          <div className="p-5"><StatusStack rows={o.charts.branchHealth} empty={o.charts.branchHealth.length ? "No cameras assigned to branches yet." : "No branches yet."} /></div>
        </Card>
      </div>
    </>
  );
}
