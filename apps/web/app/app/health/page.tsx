"use client";
import Link from "next/link";
import { HeartPulse, Router } from "lucide-react";
import { useEffect } from "react";
import { useApi } from "@/lib/useApi";
import { edgeOnline, relative } from "@/lib/format";
import { Alert, Badge, Card, CardHeader, EmptyState, PageHeader, Spinner, Stat, Table, Td, Th } from "@/components/ui";
import { OutageCard, type Outage, type OutageAlert } from "@/components/OutageCard";
import { StatusStack } from "@/components/charts";
import { CameraStatusBadge, STATUS, type CameraStatus } from "@/components/camera";

type Row = {
  id: string; name: string; branch_name: string; status: string; connection_mode: string; last_health_check_at: string | null;
  last_connected_at: string | null; last_error_message: string | null; resolution: string | null; health_fail_streak: number;
  uptime_24h: number | null; uptime_7d: number | null; checks_24h: number; avg_latency_ms: number | null; recent: string[] | null;
};
type Edge = { id: string; name: string; branch_name: string; status: string; last_seen_at: string | null; agent_version: string | null; cameras: number };

// Status colours (always shown with a text label nearby): good / warning / critical / serious.
const CHECK_COLOR: Record<string, string> = { online: "#0aac23", unstable: "#fbb315", offline: "#dc3c3d", auth_failed: "#f18a59", error: "#f18a59" };

function CheckStrip({ checks }: { checks: string[] | null }) {
  if (!checks?.length) return <span className="text-xs text-ink-400">No checks yet</span>;
  const ok = checks.filter((c) => c === "online").length;
  return (
    <div className="flex items-center gap-2">
      <div className="flex h-4 min-w-0 items-end gap-[2px]" aria-hidden>
        {checks.map((s, i) => <span key={i} title={STATUS[s as CameraStatus]?.label ?? s} className="h-full w-1.5 rounded-[2px]" style={{ background: CHECK_COLOR[s] ?? "#6b7b98" }} />)}
      </div>
      <span className="sr-only">{ok} of {checks.length} recent checks succeeded</span>
    </div>
  );
}


export default function HealthPage() {
  const { data, error, reload } = useApi<{ cameras: Row[]; edgeDevices: Edge[]; outages: Outage[]; outageAlert: OutageAlert }>("/tenant/camera-health");
  useEffect(() => { const t = setInterval(() => void reload(), 30_000); return () => clearInterval(t); }, [reload]);

  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const count = (s: string) => data.cameras.filter((c) => c.status === s).length;
  const problems = count("offline") + count("auth_failed") + count("error");
  const byBranch = Object.values(data.cameras.reduce<Record<string, { name: string; cameras: number; online: number; unstable: number; offline: number }>>((acc, c) => {
    const b = (acc[c.branch_name] ??= { name: c.branch_name, cameras: 0, online: 0, unstable: 0, offline: 0 });
    b.cameras++;
    if (c.status === "online") b.online++; else if (c.status === "unstable") b.unstable++; else if (["offline", "auth_failed", "error"].includes(c.status)) b.offline++;
    return acc;
  }, {}));

  return (
    <>
      <PageHeader title="Camera health" description="Each camera is checked about once a minute. This page refreshes every 30 seconds." />
      {data.cameras.length === 0 ? (
        <Card><EmptyState icon={<HeartPulse className="size-8" />} title="No cameras to monitor yet"><Link href="/app/cameras" className="underline">Add a camera</Link> and its health appears here.</EmptyState></Card>
      ) : <>
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
          <Stat label="Online" value={count("online")} tone="good" sub={`of ${data.cameras.length} cameras`} />
          <Stat label="Unstable" value={count("unstable")} tone={count("unstable") ? "warning" : undefined} sub="Recent checks failing" />
          <Stat label="Offline or failing" value={problems} tone={problems ? "critical" : undefined} sub={`${count("auth_failed")} login failed`} />
          <Stat label="Waiting for first check" value={count("not_configured")} />
          <Stat label="Edge devices online" value={`${data.edgeDevices.filter(edgeOnline).length} / ${data.edgeDevices.length}`} />
        </div>
        <OutageCard alert={data.outageAlert} outages={data.outages} reload={reload} />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-1">
            <CardHeader title="By branch" description="Current status of cameras at each branch." />
            <div className="p-5"><StatusStack rows={byBranch} empty="No cameras yet." /></div>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader title="Cameras" description="Problems first. The strip shows the last 30 checks, oldest on the left." />
            <Table stack>
              <thead><tr><Th>Camera</Th><Th>Status</Th><Th>Recent checks</Th><Th className="text-right">Uptime 24 h</Th><Th className="text-right">7 days</Th><Th className="text-right">Response</Th><Th>Last check</Th></tr></thead>
              <tbody>{data.cameras.map((c) => (
                <tr key={c.id}>
                  <Td><Link href={`/app/cameras/${c.id}`} className="font-medium text-ink-100 hover:text-accent-300">{c.name}</Link><div className="text-xs text-ink-400">{c.branch_name} · {c.connection_mode === "edge" ? "Edge" : "Direct"}</div></Td>
                  <Td label="Status"><CameraStatusBadge status={c.status} />{c.last_error_message && c.status !== "online" && <div className="mt-1 max-w-56 text-xs text-ink-400">{c.last_error_message}</div>}</Td>
                  <Td label="Recent checks"><CheckStrip checks={c.recent} /></Td>
                  <Td label="Uptime 24 h" className="text-right tabular-nums">{c.uptime_24h === null ? "—" : `${c.uptime_24h}%`}</Td>
                  <Td label="7 days" className="text-right tabular-nums">{c.uptime_7d === null ? "—" : `${c.uptime_7d}%`}</Td>
                  <Td label="Response" className="text-right tabular-nums text-xs">{c.avg_latency_ms === null ? "—" : `${c.avg_latency_ms} ms`}</Td>
                  <Td label="Last check" className="whitespace-nowrap text-xs">{relative(c.last_health_check_at)}</Td>
                </tr>
              ))}</tbody>
            </Table>
            <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-ink-700 px-4 py-2.5 text-xs text-ink-300">
              {(["online", "unstable", "offline", "auth_failed"] as const).map((s) => <span key={s} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: CHECK_COLOR[s] }} />{STATUS[s].label}</span>)}
            </div>
          </Card>
        </div>
      </>}

      {data.edgeDevices.length > 0 && (
        <Card className="mt-4">
          <CardHeader title="Edge devices" description="Considered offline after 3 minutes without contact." action={<Link href="/app/cameras/edge" className="text-xs text-accent-300 hover:underline">Manage</Link>} />
          <Table stack>
            <thead><tr><Th>Device</Th><Th>Status</Th><Th className="text-right">Cameras</Th><Th>Last contact</Th><Th>Version</Th></tr></thead>
            <tbody>{data.edgeDevices.map((e) => (
              <tr key={e.id}>
                <Td><span className="inline-flex items-center gap-2 text-ink-100"><Router className="size-4 text-ink-400" aria-hidden />{e.name}</span><div className="text-xs text-ink-400">{e.branch_name}</div></Td>
                <Td label="Status">{e.status === "pending" ? <Badge>Not enrolled</Badge> : edgeOnline(e) ? <Badge tone="good" dot>Online</Badge> : <Badge tone="critical" dot>Offline</Badge>}</Td>
                <Td label="Cameras" className="text-right tabular-nums">{e.cameras}</Td>
                <Td label="Last contact" className="text-xs">{relative(e.last_seen_at)}</Td>
                <Td label="Version" className="text-xs">{e.agent_version ?? "—"}</Td>
              </tr>
            ))}</tbody>
          </Table>
        </Card>
      )}
    </>
  );
}
