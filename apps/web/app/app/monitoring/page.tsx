"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Brain, Camera, CircleAlert, EyeOff, ListChecks, ScanEye, ShieldCheck, TriangleAlert, VideoOff } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { num } from "@/lib/format";
import { Alert, Badge, Button, ButtonLink, Card, CardHeader, EmptyState, PageHeader, Spinner, Td, Th, cx } from "@/components/ui";
import { ATTENTION, CAP, EvidenceCard, Problems, type CapStatus, type MonCamera, type Violation } from "@/components/monitoring";
import { ViolationList } from "@/components/ViolationList";
import { CameraStatusBadge } from "@/components/camera";

type Data = { canManage: boolean; detections: { key: string; name: string }[]; cameras: MonCamera[]; violations: Violation[];
  totals: { cameras: number; connected: number; processing: number; detectionOn: number; offline: number; poorQuality: number; attention: number; violations: number | null } };
const FILTER = {
  all: { label: "All cameras", f: () => true }, connected: { label: "Connected", f: (c: MonCamera) => c.online }, processing: { label: "AI running", f: (c: MonCamera) => c.aiRunning }, detection: { label: "Detection on", f: (c: MonCamera) => c.aiOn && c.rulesOn > 0 },
  offline: { label: "Offline", f: (c: MonCamera) => c.attention.includes("offline") }, quality: { label: "Poor picture", f: (c: MonCamera) => c.quality.problems.length > 0 }, attention: { label: "Need attention", f: (c: MonCamera) => c.attention.length > 0 },
};
type Key = keyof typeof FILTER;
/** The headings of the matrix must fit in a narrow column. */
const SHORT: Record<string, string> = { head: "Cap or hairnet", uniform: "Uniform", shoes: "Shoes", gloves: "Gloves", mask: "Mask", handwashing: "Hand-washing", restricted: "No-entry area", unsafe: "Unsafe acts", people: "People count", area: "Clean area", tamper: "Camera blocked" };

function Count({ label, value, sub, icon: I, tone, on, onClick }: { label: string; value: number; sub: string; icon: typeof Camera; tone?: string; on: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-pressed={on} data-tilt className={cx("lm-card lm-lift rounded-xl border px-4 py-3.5 text-left", on ? "border-accent-400" : "border-ink-700")}>
      <span className="flex min-h-5 items-center justify-between gap-2 text-xs font-medium text-ink-300">{label}<span className={cx("lm-tile -my-1.5 size-8", tone)}><I className="size-4" aria-hidden /></span></span>
      <span className="mt-2 block text-2xl font-semibold tabular-nums tracking-tight text-strong">{num(value)}</span>
      <span className="mt-1 block text-xs text-ink-400">{sub}</span>
    </button>
  );
}

export default function MonitoringPage() {
  const { data, error, status, reload } = useApi<Data>("/tenant/monitoring");
  const [show, setShow] = useState<Key>("all");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === "visible") void reload(); }, 15_000); return () => clearInterval(t); }, [reload]);
  if (!data && error) return <><PageHeader title="All-camera monitoring" /><Alert tone={status === 404 ? "warning" : "critical"}>{status === 404 ? "This page needs the newest Lensmon server. It starts working after the server update." : error}</Alert></>;
  if (!data) return <Spinner />;
  const t = data.totals, cams = data.cameras.filter(FILTER[show].f).sort((a, b) => Number(b.attention.length > 0) - Number(a.attention.length > 0));
  const pick = (key: Key) => {
    setShow(show === key ? "all" : key);
    // On a phone the list is below the numbers, so a press would seem to do nothing.
    if (list.current && list.current.getBoundingClientRect().top > innerHeight * 0.7) list.current.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  const count = (key: Key, label: string, value: number, sub: string, icon: typeof Camera, tone?: string) => <Count label={label} value={value} sub={sub} icon={icon} tone={tone} on={show === key} onClick={() => pick(key)} />;
  return (
    <>
      <PageHeader title="All-camera monitoring" description="What every camera sees, and what AI can honestly check on it." actions={<ButtonLink variant="secondary" href="/app/live">Live video</ButtonLink>} />
      {data.cameras.length === 0 ? <Card><EmptyState icon={<Camera className="size-8" />} title="No cameras yet"><Link href="/app/cameras" className="underline">Add a camera</Link> and it appears here.</EmptyState></Card> : <>
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          {count("connected", "Connected cameras", t.connected, `of ${t.cameras} cameras`, Camera, "text-good")}
          {count("processing", "AI running now", t.processing, "Cameras AI looks at", Brain, t.processing ? "text-good" : undefined)}
          {count("detection", "Detection turned on", t.detectionOn, "With at least one rule", ListChecks)}
          {count("offline", "Offline", t.offline, "No video or login failed", VideoOff, t.offline ? "text-critical" : undefined)}
          {count("quality", "Poor picture", t.poorQuality, "Dark, blurred or blocked", EyeOff, t.poorQuality ? "text-warning" : undefined)}
          {count("attention", "Need attention", t.attention, "Someone should look", TriangleAlert, t.attention ? "text-warning" : undefined)}
          {t.violations !== null && <Link href="/app/alerts" data-tilt className="lm-card lm-lift col-span-2 rounded-xl border border-ink-700 px-4 py-3.5">
            <span className="flex min-h-5 items-center justify-between gap-2 text-xs font-medium text-ink-300">Active violations<span className={cx("lm-tile -my-1.5 size-8", t.violations ? "text-critical" : "text-good")}>{t.violations ? <CircleAlert className="size-4" aria-hidden /> : <ShieldCheck className="size-4" aria-hidden />}</span></span>
            <span className="mt-2 block text-2xl font-semibold tabular-nums tracking-tight text-strong">{num(t.violations)}</span>
            <span className="mt-1 block text-xs text-ink-400">{t.violations ? "Open alerts nobody has closed yet" : "No open alerts"}</span></Link>}
        </div>

        <Card className="mb-4 scroll-mt-32" ref={list}>
          <CardHeader title={`${FILTER[show].label} (${cams.length})`} description="Cameras that need attention come first. Open one to see the reason, test it and change it."
            action={show !== "all" && <Button variant="ghost" onClick={() => setShow("all")}>Show all</Button>} />
          {cams.length === 0 ? <EmptyState icon={<ScanEye className="size-7" />} title="No camera here now" /> : <>
            <table className="hidden w-full table-fixed text-left text-sm xl:table">
              <thead><tr><Th>Camera</Th><Th className="w-36">Picture</Th>{data.detections.map((d) => <Th key={d.key} className="w-[3.75rem] !px-0.5 text-center align-bottom !text-[10px] !leading-tight !tracking-normal"><span className="block whitespace-normal">{SHORT[d.key] ?? d.name}</span></Th>)}</tr></thead>
              <tbody>{cams.map((c) => (
                <tr key={c.id}>
                  <Td><Link href={`/app/monitoring/${c.id}`} title={c.name} className="line-clamp-2 font-medium text-ink-100 [overflow-wrap:anywhere] hover:text-accent-300">{c.name}</Link>
                    <div className="truncate text-xs text-ink-400" title={c.branch}>{c.branch}</div>
                    {c.attention.length > 0 && <div className="mt-0.5 text-xs text-warning">{c.attention.map((a) => ATTENTION[a]).join(". ")}</div>}</Td>
                  <Td><Problems cam={c} /></Td>
                  {c.capabilities.map((k) => { const s = CAP[k.status], I = s.icon; return <Td key={k.key} className="!px-1 text-center"><span title={`${k.name}: ${s.label}. ${k.reason}`} className={cx("mx-auto inline-flex size-7 items-center justify-center rounded-md", s.text, k.running && "bg-ink-700/70 ring-1 ring-inset ring-ink-600")}><I className="size-4" aria-hidden /><span className="sr-only">{k.name}: {s.label}{k.running ? ", running" : ""}</span></span></Td>; })}
                </tr>))}</tbody>
            </table>
            <ul className="divide-y divide-ink-700 xl:hidden">{cams.map((c) => {
              const groups = (Object.keys(CAP) as CapStatus[]).map((s) => [s, c.capabilities.filter((k) => k.status === s).length] as const).filter(([, n]) => n);
              return <li key={c.id}><Link href={`/app/monitoring/${c.id}`} className="block space-y-2 px-4 py-3.5">
                <span className="flex items-center justify-between gap-3"><span className="min-w-0"><span className="block truncate text-sm font-medium text-ink-100">{c.name}</span><span className="block truncate text-xs text-ink-400">{c.branch}</span></span><span className="shrink-0"><CameraStatusBadge status={c.status} /></span></span>
                {c.attention.length > 0 && <span className="block text-xs text-warning">{c.attention.map((a) => ATTENTION[a]).join(". ")}</span>}
                {c.quality.problems.length > 0 && <Problems cam={c} />}
                <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-300">{groups.map(([s, n]) => { const I = CAP[s].icon; return <span key={s} className="inline-flex items-center gap-1"><I className={cx("size-3.5", CAP[s].text)} aria-hidden />{n} {CAP[s].label.toLowerCase()}</span>; })}</span>
              </Link></li>; })}</ul>
          </>}
          <div className="flex flex-wrap gap-x-5 gap-y-1.5 border-t border-ink-700 px-4 py-3 text-xs text-ink-300">
            {(Object.keys(CAP) as CapStatus[]).map((s) => { const I = CAP[s].icon; return <span key={s} title={CAP[s].help} className="inline-flex items-center gap-1.5"><I className={cx("size-3.5", CAP[s].text)} aria-hidden />{CAP[s].label}</span>; })}
            <span className="hidden items-center gap-1.5 xl:inline-flex"><span className="size-3.5 rounded bg-ink-700 ring-1 ring-inset ring-ink-600" aria-hidden />Rule running now</span>
          </div>
        </Card>

        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
          {t.violations !== null && <Card className="lg:col-span-2">
            <CardHeader title="Newest open violations" description="Each with its photo and the ten seconds around it." action={<ButtonLink variant="ghost" href="/app/alerts">All alerts</ButtonLink>} />
            {data.violations.length ? <ViolationList items={data.violations} /> : <EmptyState icon={<ShieldCheck className="size-7" />} title="No open violations">{t.processing ? "New ones appear here as they happen." : "AI is not running on any camera now, so nothing can be found."}</EmptyState>}
          </Card>}
          <div className="space-y-4">
            {t.violations !== null && <EvidenceCard />}
            <Card><CardHeader title="Good to know" /><div className="space-y-2 p-5 text-sm text-ink-300">
              <p>A check is <Badge tone="good">Active</Badge> only after a person confirmed on that camera that AI sees correctly.</p>
              <p>Cap, uniform, shoes, gloves and mask stay unavailable until AI learned them from your own photos and passed a test.</p>
              {data.canManage && <ButtonLink variant="secondary" href="/app/hygiene/teach">Teach AI</ButtonLink>}</div></Card>
          </div>
        </div>
      </>}
    </>
  );
}
