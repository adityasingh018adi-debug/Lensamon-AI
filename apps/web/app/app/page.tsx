"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertOctagon, Bell, BrainCircuit, Building2, Camera, ClipboardCheck, ImageOff, MonitorPlay, Plus, ShieldCheck, Wifi, WifiOff } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { date, daysUntil, num, relative } from "@/lib/format";
import { Alert, ButtonLink, Card, CardHeader, EmptyState, PageHeader, Select, Skeleton, Stat, SubscriptionBadge } from "@/components/ui";
import { BarChart, HBarList, PercentLine } from "@/components/charts";
import { PriorityBadge, TYPE_LABEL } from "@/components/ai";
import { CameraNetwork, type NetCamera } from "@/components/CameraNetwork";
import { Bar, Change, KIND, ScoreRing, type Compliance } from "@/components/compliance";
import { CountUp } from "@/components/CountUp";
import { CommandBar } from "@/components/CommandBar";
import { LivePlayer } from "@/components/camera";

type Overview = {
  cameras: { total: number; online: number; offline: number; unstable: number; not_configured: number; ai_enabled: number; ai_active: number; ai_error: number };
  alerts: { today: number; yesterday_by_now: number; critical_open: number; pending: number; ai_events_today: number };
  subscription: null | { plan_name: string; status: string; camera_limit: number; current_period_end: string };
  usage: { ai_frames_30d: number };
  charts: {
    daily: { day: string; events: number }[];
    categories: { detection_type: string; events: number }[];
    branchHealth: { id: string; name: string; cameras: number; online: number; offline: number; unstable: number; open_alerts: number }[];
    uptime: { day: string; uptime_pct: number; checks: number }[];
  };
  network: NetCamera[]; locations: { id: string; name: string }[];
};
type AlertRow = { id: string; title: string; description: string | null; camera_name: string; branch_name: string | null; priority: string; first_seen_at: string; snapshot_url: string | null };

const shortDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });

export default function Dashboard() {
  const { me, can } = useSession();
  const [branch, setBranch] = useState("");
  const q = branch ? `branchId=${branch}` : "";
  const { data: o, error, reload } = useApi<Overview>(`/tenant/overview?${q}`);
  const alerts = useApi<{ alerts: AlertRow[] }>(can("alerts.view") ? `/tenant/alerts?limit=5&${q}` : null);
  const comp = useApi<Compliance>(can("reports.view") ? `/tenant/hygiene/compliance?days=7&${q}` : null);
  const reloadAlerts = alerts.reload;
  // Keeps the numbers current while someone is looking at the page.
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") { void reload(); void reloadAlerts(); } }, 30_000);
    return () => clearInterval(t);
  }, [reload, reloadAlerts]);

  if (!o) return error ? <Alert tone="critical">{error}</Alert> : <Loading />;
  const s = o.subscription, c = o.cameras, a = o.alerts, k = comp.data;
  const preview = o.network.find((x) => x.status === "online") ?? null;
  const diff = a.today - a.yesterday_by_now;
  const ai = !c.ai_enabled ? { value: "Off", sub: "No camera has AI on", tone: undefined } : c.ai_error ? { value: `${c.ai_active}/${c.ai_enabled}`, sub: `${c.ai_error} with a problem`, tone: "critical" as const }
    : { value: `${c.ai_active}/${c.ai_enabled}`, sub: c.ai_active === c.ai_enabled ? "All analysing now" : `${c.ai_enabled - c.ai_active} waiting for video`, tone: c.ai_active === c.ai_enabled ? "good" as const : "warning" as const };

  return (
    <>
      <PageHeader title="Overview" description={me.user.role === "client_viewer" ? "The cameras you are allowed to see." : `What is happening at ${me.tenant?.name}.`}
        actions={o.locations.length > 1 && (
          <Select aria-label="Location" className="!w-auto max-w-[60vw]" value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">All locations</option>{o.locations.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>)} />

      <CommandBar overview={o} />

      <div className="space-y-3 empty:hidden [&:not(:empty)]:mb-5">
        {error && <Alert tone="warning">The latest numbers could not be loaded: {error}</Alert>}
        {s && (s.status === "expired" || s.status === "suspended") && (
          <Alert tone="critical">Your subscription has {s.status === "expired" ? "expired" : "been suspended"}. Camera monitoring will be paused. Contact Lensmon AI to renew; your data is kept.</Alert>)}
        {s && s.status === "trialing" && daysUntil(s.current_period_end) <= 5 && (
          <Alert tone="warning">Your trial ends on {date(s.current_period_end)}. <Link className="underline" href="/app/subscription">View subscription</Link></Alert>)}
        {c.total === 0 && !branch && <Alert>No cameras are connected yet.{" "}
          {me.user.role === "client_admin" ? <>Add your <Link href="/app/branches" className="underline">locations</Link>, then add cameras on the <Link href="/app/cameras" className="underline">Cameras</Link> page. Cameras on a private network connect through an <Link href="/app/cameras/edge" className="underline">Edge device</Link>.</>
            : <>Your administrator has not given you access to any cameras yet.</>}</Alert>}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Stat label="Total cameras" icon={<Camera className="size-4" />} value={<CountUp value={c.total} />} sub={s ? `of ${s.camera_limit} on your plan` : `${c.ai_enabled} with AI on`} />
        <Stat label="Cameras online" icon={<Wifi className="size-4" />} tone={c.online ? "good" : undefined} value={<CountUp value={c.online} />} sub={c.unstable ? `${c.unstable} unstable` : c.total ? `${Math.round((c.online / c.total) * 100)}% of cameras` : "—"} />
        <Stat label="Cameras offline" icon={<WifiOff className="size-4" />} tone={c.offline ? "critical" : undefined} value={<CountUp value={c.offline} />} sub={c.not_configured ? `${c.not_configured} not checked yet` : c.offline ? <Link className="underline" href="/app/health">See why</Link> : "Nothing offline"} />
        <Stat label="AI processing" icon={<BrainCircuit className="size-4" />} tone={ai.tone} value={ai.value} sub={ai.sub} />
        <Stat label="Open alerts" icon={<Bell className="size-4" />} tone={a.critical_open ? "critical" : a.pending ? "warning" : undefined} value={<CountUp value={a.pending} />} sub={a.critical_open ? `${a.critical_open} critical` : "waiting for someone"} />
        <Stat label="Alerts today" icon={<AlertOctagon className="size-4" />} value={<CountUp value={a.today} />} sub={diff ? `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"} than this time yesterday` : "Same as this time yesterday"} />
        <Stat label="Compliance, 7 days" icon={<ClipboardCheck className="size-4" />} value={k?.score != null ? <CountUp value={k.score} suffix="%" digits={k.score % 1 ? 1 : 0} /> : "—"} sub={k?.score != null ? `${num(k.passed)} of ${num(k.passed + k.failed)} checks passed` : "No checks recorded yet"} />
        <Stat label="Active locations" icon={<Building2 className="size-4" />} value={<CountUp value={o.charts.branchHealth.filter((b) => b.cameras > 0).length} />} sub={`of ${o.charts.branchHealth.length} set up`} />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-3">
          <CardHeader title="Camera network" description="Every camera and its state now. Select one to open it." action={<Link href="/app/health" className="shrink-0 text-xs text-accent-300 hover:text-white">Camera health</Link>} />
          <div className="p-4 sm:p-5">{o.network.length ? <CameraNetwork cameras={o.network} total={c.total} /> : <EmptyState icon={<Camera className="size-6" />} title="No cameras here yet" />}</div>
        </Card>
        <Card className="flex flex-col xl:col-span-2">
          <CardHeader title="Needs attention" description="Newest open alerts" action={<Link href="/app/alerts" className="shrink-0 text-xs text-accent-300 hover:text-white">All alerts</Link>} />
          {!alerts.data ? <div className="space-y-3 p-5">{alerts.error ? <Alert tone="critical">{alerts.error}</Alert> : [0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>
            : alerts.data.alerts.length === 0 ? <EmptyState icon={<ShieldCheck className="size-6 text-good" />} title="Nothing needs attention">New alerts show up here with a photo and the reason.</EmptyState> : (
              <ul className="divide-y divide-ink-700/60">{alerts.data.alerts.map((x) => (
                <li key={x.id}><Link href={`/app/alerts/${x.id}`} className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-ink-750/50">
                  <span className="flex aspect-video w-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-ink-900 text-ink-400">{x.snapshot_url ? <img src={x.snapshot_url} alt="" loading="lazy" className="size-full object-cover" /> : <ImageOff className="size-4" aria-label="No photo" />}</span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-ink-100">{x.title}</span><span className="block truncate text-xs text-ink-300">{x.branch_name ? `${x.branch_name} · ` : ""}{relative(x.first_seen_at)}</span></span>
                  <PriorityBadge priority={x.priority as never} />
                </Link></li>))}</ul>)}
        </Card>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-5">
        <Card className="xl:col-span-2">
          <CardHeader title="Live preview" description={preview ? `${preview.name} · ${preview.branch}` : "First online camera"} action={<Link href="/app/live" className="shrink-0 text-xs text-accent-300 hover:text-white">All live cameras</Link>} />
          <div className="p-4 sm:p-5">{preview ? <Preview id={preview.id} /> : <EmptyState icon={<WifiOff className="size-6" />} title="No camera is online">Live video appears here as soon as a camera is online.</EmptyState>}</div>
        </Card>
        <Card className="xl:col-span-3">
          <CardHeader title="Hygiene compliance" description="Tasks, temperatures and photos your team recorded in the last 7 days" action={<Link href="/app/compliance" className="shrink-0 text-xs text-accent-300 hover:text-white">Details</Link>} />
          {!k ? <div className="p-5">{comp.error ? <Alert tone="critical">{comp.error}</Alert> : <Skeleton className="h-36" />}</div> : k.score === null ? (
            <EmptyState icon={<ClipboardCheck className="size-6" />} title="No checks to score yet" action={<ButtonLink variant="secondary" href="/app/hygiene">Open food safety</ButtonLink>}>The score starts when tasks, temperatures or photos are recorded.</EmptyState>
          ) : (
            <div className="flex flex-col items-center gap-6 p-5 sm:flex-row">
              <ScoreRing score={k.score} />
              <div className="w-full flex-1 space-y-3.5">
                {k.kinds.map((x) => <div key={x.kind}><div className="mb-1.5 flex justify-between text-xs"><span className="text-ink-200">{KIND[x.kind]}</span><span className="tabular-nums text-ink-300">{x.score === null ? "No checks" : `${x.passed} of ${x.passed + x.failed} · ${x.score}%`}</span></div><Bar score={x.score} /></div>)}
                <p className="text-xs text-ink-300"><Change now={k.score} before={k.previousScore} days={7} /></p>
              </div>
            </div>
          )}
        </Card>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="AI detections" description="Last 14 days, India time" />
          <div className="p-5"><BarChart unit="events" data={o.charts.daily.map((d) => ({ label: shortDay(d.day), value: d.events, hint: date(d.day) }))}
            empty="No AI detections in the last 14 days. They appear here once cameras with AI rules are connected." /></div>
        </Card>
        <Card>
          <CardHeader title="What was detected" description="Last 30 days" />
          <div className="p-5"><HBarList unit="events" data={o.charts.categories.map((x) => ({ label: TYPE_LABEL[x.detection_type] ?? x.detection_type, value: x.events }))} empty="No detections in the last 30 days." /></div>
        </Card>
        <Card>
          <CardHeader title="Camera uptime" description="Share of health checks that found cameras online, last 7 days" />
          <div className="p-5"><PercentLine data={o.charts.uptime.map((d) => ({ label: shortDay(d.day), value: d.uptime_pct, hint: `${date(d.day)} · ${d.checks} checks` }))}
            empty="No health checks yet. Uptime is calculated from real camera checks." /></div>
        </Card>
        <Card>
          <CardHeader title="Locations" description="Cameras online and open alerts" />
          {o.charts.branchHealth.length === 0 ? <EmptyState icon={<Building2 className="size-6" />} title="No locations yet" /> : (
            <ul className="max-h-72 divide-y divide-ink-700/60 overflow-y-auto">{o.charts.branchHealth.map((b) => (
              <li key={b.id} className="flex items-center gap-4 px-5 py-3 text-sm">
                <span className="min-w-0 flex-1 truncate text-ink-100">{b.name}</span>
                <span className="tabular-nums text-ink-300">{b.cameras ? `${b.online}/${b.cameras} online` : "No cameras"}</span>
                <span className={`w-20 text-right tabular-nums ${b.open_alerts ? "text-warning" : "text-ink-400"}`}>{b.open_alerts} alert{b.open_alerts === 1 ? "" : "s"}</span>
              </li>))}</ul>)}
        </Card>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <ButtonLink variant="secondary" href="/app/live"><MonitorPlay className="size-4" /> Watch live</ButtonLink>
        {can("cameras.manage") && <ButtonLink variant="secondary" href="/app/cameras"><Plus className="size-4" /> Add a camera</ButtonLink>}
        {can("cameras.manage") && <ButtonLink variant="secondary" href="/app/ai"><BrainCircuit className="size-4" /> Set up AI</ButtonLink>}
        {can("reports.view") && <ButtonLink variant="secondary" href="/app/hygiene"><ClipboardCheck className="size-4" /> Fill in today&apos;s checks</ButtonLink>}
        {s && <span className="ml-auto flex items-center gap-2 text-xs text-ink-300">{s.plan_name} <SubscriptionBadge status={s.status} /> until {date(s.current_period_end)}</span>}
      </div>
    </>
  );
}

/** Live video starts only on request, so an open dashboard does not use the site's upload line all day. */
function Preview({ id }: { id: string }) {
  const [play, setPlay] = useState(false);
  return (
    <div className="relative aspect-video overflow-hidden rounded-lg bg-black">
      {play ? <LivePlayer cameraId={id} stream="sub" className="absolute inset-0" /> : (
        <button onClick={() => setPlay(true)} className="group absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[radial-gradient(60%_80%_at_50%_40%,#1b2b4a,#0a101d)] text-sm text-ink-200 hover:text-white">
          <span className="flex size-14 items-center justify-center rounded-full bg-accent-600 text-white transition-transform group-hover:scale-105"><MonitorPlay className="size-6" aria-hidden /></span>Show live video
        </button>)}
    </div>
  );
}

function Loading() {
  return (
    <div role="status" aria-label="Loading">
      <Skeleton className="mb-6 h-8 w-48" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-5"><Skeleton className="h-96 xl:col-span-3" /><Skeleton className="h-96 xl:col-span-2" /></div>
    </div>
  );
}
