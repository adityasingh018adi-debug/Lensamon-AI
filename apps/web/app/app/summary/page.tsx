"use client";
import Link from "next/link";
import { Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CircleCheckBig } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { Alert, Badge, Card, CardHeader, EmptyState, Input, PageHeader, Spinner, Stat } from "@/components/ui";

type Summary = {
  day: string; today: string; alerts: { total: number; important: number; unanswered: number; open_now: number }; topCameras: { id: string; name: string; branch: string; alerts: number }[];
  cameras: { total: number; offline: { id: string; name: string; branch: string }[] }; tasks: { open: number; late: number; to_check: number; fixed: number };
  checks: { score: number | null; passed: number; failed: number; problems: number; missed: number; unreviewedPhotos: number; list: { branch: string; text: string }[]; branches: { name: string; score: number | null; failed: number }[] };
};
const SHOWN = 20;
const long = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" });
const more = (href: string, text: string) => <Link href={href} className="shrink-0 text-xs text-accent-300 hover:text-strong">{text}</Link>;

function Page() {
  const router = useRouter(), path = usePathname(), day = useSearchParams().get("day");
  const { data: d, error } = useApi<Summary>(`/tenant/summary${day ? `?day=${encodeURIComponent(day)}` : ""}`);
  if (!d) return error ? <Alert tone="critical">{error}</Alert> : <Spinner />;
  const c = d.checks;
  return (
    <>
      <PageHeader title="Daily summary" description={`${long(d.day)}${d.day === d.today ? " (so far)" : ""}`}
        actions={<Input type="date" className="w-44" aria-label="Day" value={d.day} max={d.today} onChange={(e) => e.target.value && router.replace(`${path}?day=${e.target.value}`)} />} />
      {error && <div className="mb-4"><Alert tone="critical">{error}</Alert></div>}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Checks passed" value={c.score === null ? "—" : `${c.score}%`} sub={c.score === null ? "nothing was checked" : `${c.passed} of ${c.passed + c.failed}`} />
        <Stat label="Camera alerts" value={d.alerts.total} sub={`${d.alerts.unanswered} unanswered`} tone={d.alerts.unanswered ? "warning" : undefined} />
        <Stat label="Tasks fixed" value={d.tasks.fixed} sub={`now ${d.tasks.open} to do, ${d.tasks.late} late`} tone={d.tasks.late ? "critical" : undefined} />
        <Stat label="Cameras offline" value={d.cameras.offline.length} sub={`right now, of ${d.cameras.total}`} tone={d.cameras.offline.length ? "critical" : undefined} />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="self-start lg:col-span-2">
          <CardHeader title="Problems and missed checks" description={`${c.problems} problem${c.problems === 1 ? "" : "s"}, ${c.missed} missed${c.unreviewedPhotos ? `, ${c.unreviewedPhotos} photos not looked at yet` : ""}`} action={more("/app/hygiene", "Food safety")} />
          {c.list.length ? <ul className="divide-y divide-ink-700/60">{c.list.slice(0, SHOWN).map((x, i) => (
            <li key={i} className="flex items-center justify-between gap-4 px-5 py-2.5 text-sm"><span className="min-w-0 text-ink-100">{x.text}</span><span className="shrink-0 text-xs text-ink-400">{x.branch}</span></li>))}
            {c.list.length > SHOWN && <li className="px-5 py-2.5 text-xs text-ink-400">and {c.list.length - SHOWN} more on the Food safety page</li>}</ul>
            : <EmptyState icon={<CircleCheckBig className="size-8" />} title={c.score === null ? "Nothing was checked this day" : "Every check passed"} />}
        </Card>
        <div className="space-y-4">
          {c.branches.length > 1 && <Card><CardHeader title="By location" description="Share of checks passed" /><ul className="divide-y divide-ink-700/60">{c.branches.map((b) => <li key={b.name} className="flex justify-between gap-4 px-5 py-2.5 text-sm"><span className="min-w-0 truncate text-ink-100">{b.name}</span><span className="tabular-nums text-ink-200">{b.score === null ? "—" : `${b.score}%`}</span></li>)}</ul></Card>}
          <Card><CardHeader title="Most camera alerts" action={more("/app/alerts", "All alerts")} />
            {d.topCameras.length ? <ul className="divide-y divide-ink-700/60">{d.topCameras.map((x) => <li key={x.id}><Link href={`/app/cameras/${x.id}`} className="flex justify-between gap-4 px-5 py-2.5 text-sm hover:bg-ink-750/50"><span className="min-w-0"><span className="block truncate text-ink-100">{x.name}</span><span className="text-xs text-ink-400">{x.branch}</span></span><span className="tabular-nums text-ink-200">{x.alerts}</span></Link></li>)}</ul>
              : <p className="px-5 py-4 text-sm text-ink-400">No alerts this day.</p>}</Card>
          {!!d.cameras.offline.length && <Card><CardHeader title="Offline right now" action={more("/app/health", "Camera health")} /><ul className="divide-y divide-ink-700/60">{d.cameras.offline.slice(0, SHOWN).map((x) => <li key={x.id}><Link href={`/app/cameras/${x.id}`} className="flex items-center justify-between gap-4 px-5 py-2.5 text-sm hover:bg-ink-750/50"><span className="min-w-0"><span className="block truncate text-ink-100">{x.name}</span><span className="text-xs text-ink-400">{x.branch}</span></span><Badge tone="critical" dot>Offline</Badge></Link></li>)}</ul></Card>}
        </div>
      </div>
      <p className="mt-4 text-xs text-ink-400">Get this every morning on your phone or by email: {more("/app/settings#morning-summary", "choose the time")}. Based on your team&rsquo;s own checks; not an official food safety rating.</p>
    </>
  );
}
export default function SummaryPage() { return <Suspense fallback={<Spinner />}><Page /></Suspense>; }
