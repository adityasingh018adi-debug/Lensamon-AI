"use client";
import Link from "next/link";
import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Brain, Camera as CameraIcon, ClipboardCheck, Maximize2, Pencil } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { saveSnapshot } from "@/lib/snapshot";
import type { StreamStats } from "@/lib/stream-quality";
import { Diagnostics, type EdgeState } from "@/components/diagnostics";
import { PriorityBadge } from "@/components/ai";
import { useSession } from "@/lib/session";
import { dateTime, relative } from "@/lib/format";
import { Alert, Button, ButtonLink, Card, CardHeader, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";
import { CameraStatusBadge, LivePlayer, NoVideo, QUALITY, STATUS, type CameraStatus } from "@/components/camera";
import { AiBoxes, AiChip, useLiveAi } from "@/components/live-ai";
import { CameraArrows, StandardRules, type Round } from "@/components/camera-round";
import { CameraWizard } from "../CameraWizard";
import type { Camera, Meta } from "../types";

type Check = { checked_at: string; status: string; latency_ms: number | null; frame_rate: number | null; error_code: string | null; error_message: string | null };

export default function CameraDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useSession();
  const router = useRouter();
  const round = useApi<Round>("/tenant/camera-round");
  const manage = can("cameras.manage");
  const detail = useApi<{ camera: Camera; health: { uptime_24h: number | null; checks_24h: number; avg_latency_ms: number | null } }>(`/tenant/cameras/${id}`);
  const checks = useApi<{ checks: Check[] }>(`/tenant/cameras/${id}/health?hours=24`);
  const meta = useApi<Meta>(manage ? "/tenant/cameras/meta" : null);
  const [hd, setHd] = useState(true);
  const [editing, setEditing] = useState(false);

  const [stats, setStats] = useState<StreamStats | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const edges = useApi<{ edgeDevices: (EdgeState & { id: string })[] }>(manage ? "/tenant/camera-health" : null);
  const alerts = useApi<{ alerts: { id: string; title: string; priority: string; first_seen_at: string }[] }>(can("alerts.view") ? `/tenant/alerts?status=all&limit=5&cameraId=${id}` : null);
  const reloads = [detail.reload, checks.reload, edges.reload, alerts.reload];
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") for (const r of reloads) void r(); }, 30_000);
    return () => clearInterval(t);
  }, reloads);
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(null), 3000); return () => clearTimeout(t); }, [saved]);

  const ai = useLiveAi([id])[id];

  if (detail.error) return <Alert tone="critical">{detail.error}</Alert>;
  if (!detail.data) return <Spinner />;
  const { camera: c, health } = detail.data;
  const live = meta.data?.liveVideoAvailable ?? true;

  const roundCam = round.data?.cameras.find((x) => x.id === c.id);
  const fullscreen = () => { void document.getElementById("detail-player")?.requestFullscreen?.().catch(() => {}); };

  return (
    <>
      <Link href="/app/cameras" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Cameras</Link>
      <PageHeader title={c.name} description={[c.branch_name, c.location].filter(Boolean).join(" · ")}
        actions={<>
          <CameraStatusBadge status={c.status} />
          {live && <ButtonLink href={`/app/live/check?camera=${c.id}`}><ClipboardCheck className="size-4" /> Check: OK or problem</ButtonLink>}
          {manage && <ButtonLink variant="secondary" href={`/app/cameras/${c.id}/ai`}><Brain className="size-4" /> AI analysis</ButtonLink>}
          {manage && meta.data && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="size-4" /> Edit</Button>}
        </>} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="self-start overflow-hidden lg:col-span-2">
          <div id="detail-player" className="relative aspect-video bg-black">
            {live ? <LivePlayer key={`${c.id}-${hd}`} cameraId={c.id} stream={hd ? "main" : "sub"} className="size-full" onStats={setStats} overlay={(size) => <AiBoxes ai={ai} size={size} />} />
              : <NoVideo>Live video is not enabled on this installation yet.</NoVideo>}
            <CameraArrows cameras={round.data?.cameras ?? []} id={c.id} onGo={(next) => router.push(`/app/cameras/${next}`)} />
            <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex"><AiChip ai={ai} cameraId={c.id} manage={manage} status={c.status} /></div>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 text-xs text-ink-300">
            <label className="flex items-center gap-2"><input type="checkbox" checked={hd} onChange={(e) => setHd(e.target.checked)} /> Full quality{c.connection_mode === "edge" ? " (starts on request)" : ""}</label>
            <span className="flex flex-wrap items-center justify-end gap-1">{saved && <span role="status">{saved}</span>}
              <Button variant="ghost" onClick={async () => setSaved((await saveSnapshot(document.getElementById("detail-player"), c.name)) ? "Saved to your downloads" : "No picture to save yet")}><CameraIcon className="size-4" /> Save photo</Button>
              <Button variant="ghost" onClick={fullscreen}><Maximize2 className="size-4" /> Full screen</Button></span>
          </div>
        </Card>
        <Card>
          <CardHeader title="Details" />
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 px-5 py-4 text-sm">
            <dt className="text-ink-400">Status</dt><dd className="text-ink-100">{STATUS[c.status as CameraStatus]?.help ?? c.status}</dd>
            {c.last_error_message && c.status !== "online" && <><dt className="text-ink-400">Problem</dt><dd className="text-ink-100">{c.last_error_message}</dd></>}
            <dt className="text-ink-400">Last check</dt><dd className="text-ink-100">{relative(c.last_health_check_at)}</dd>
            <dt className="text-ink-400">Last online</dt><dd className="text-ink-100">{relative(c.last_connected_at)}</dd>
            <dt className="text-ink-400">Uptime (24 h)</dt><dd className="text-ink-100">{health.uptime_24h === null ? "No checks yet" : `${health.uptime_24h}% of ${health.checks_24h} checks`}</dd>
            <dt className="text-ink-400">Video</dt><dd className="text-ink-100">{[c.video_codec, c.resolution?.replace("x", "×"), c.fps ? `${c.fps} fps` : null].filter(Boolean).join(" · ") || "—"}</dd>
            <dt className="text-ink-400">Now playing</dt><dd className="text-ink-100">{stats ? <>{QUALITY[stats.quality].label}<span className="block text-xs text-ink-300">{stats.width}×{stats.height} · {stats.fps} fps · {stats.kbps} kbit/s · {stats.lossPct}% lost{stats.delayMs === null ? "" : ` · ${stats.delayMs} ms delay`}{stats.codec ? ` · ${stats.codec}` : ""}</span></> : "Nothing playing"}</dd>
            <dt className="text-ink-400">Recording</dt><dd className="text-ink-100">Only on your recorder. Lensmon does not record video.</dd>
            <dt className="text-ink-400">Connection</dt><dd className="text-ink-100">{c.connection_mode === "edge" ? `Edge device${c.edge_device_name ? `: ${c.edge_device_name}` : ""}` : "Direct"}</dd>
            {manage && <>
              <dt className="text-ink-400">Address</dt><dd className="break-all text-ink-100">{c.host}:{c.rtsp_port}</dd>
              <dt className="text-ink-400">Stream path</dt><dd className="break-all font-mono text-xs text-ink-100">{c.rtsp_path ?? (c.protocol === "onvif" ? "Discovered via ONVIF" : "—")}</dd>
              <dt className="text-ink-400">Login</dt><dd className="text-ink-100">{c.has_credentials ? "Saved (encrypted)" : "None"}</dd>
              {c.manufacturer && <><dt className="text-ink-400">Device</dt><dd className="text-ink-100">{c.manufacturer} {c.model}</dd></>}
            </>}
          </dl>
        </Card>
      </div>

      {roundCam && <div className="mt-4"><StandardRules cam={roundCam} manage={manage} /></div>}
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card><CardHeader title="Diagnostics" description="From the camera to this screen. The first problem in the list is the one to fix." />
          <Diagnostics camera={c} edge={edges.data?.edgeDevices.find((e) => e.id === c.edge_device_id)} stats={stats} ai={ai} /></Card>
        {can("alerts.view") && <Card><CardHeader title="Latest alerts" description="From this camera" action={<Link href={`/app/alerts?camera=${id}`} className="shrink-0 text-xs text-accent-300 hover:text-strong">Full history</Link>} />
          {!alerts.data ? alerts.error ? <div className="p-5"><Alert tone="critical">{alerts.error}</Alert></div> : <Spinner /> : alerts.data.alerts.length === 0 ? <p className="px-5 py-6 text-sm text-ink-300">No alerts from this camera.</p> : (
            <ul className="divide-y divide-ink-700/60">{alerts.data.alerts.map((x) => <li key={x.id}><Link href={`/app/alerts/${x.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-ink-750/50">
              <span className="min-w-0 flex-1"><span className="block truncate text-sm text-ink-100">{x.title}</span><span className="block text-xs text-ink-300">{relative(x.first_seen_at)}</span></span><PriorityBadge priority={x.priority as never} /></Link></li>)}</ul>)}
        </Card>}
      </div>

      <Card className="mt-4">
        <CardHeader title="Health checks, last 24 hours" description="Checked about once a minute. Newest first." />
        {!checks.data ? <Spinner /> : checks.data.checks.length === 0 ? <p className="px-5 py-6 text-sm text-ink-400">No health checks have run yet.</p> : (
          <Table stack>
            <thead><tr><Th>Time</Th><Th>Result</Th><Th className="text-right">Response</Th><Th>Details</Th></tr></thead>
            <tbody>{checks.data.checks.slice(0, 50).map((h) => (
              <tr key={h.checked_at}><Td label="Time" className="whitespace-nowrap text-xs">{dateTime(h.checked_at)}</Td><Td label="Result"><CameraStatusBadge status={h.status} /></Td>
                <Td label="Response" className="text-right tabular-nums text-xs">{h.latency_ms !== null ? `${h.latency_ms} ms` : "—"}</Td><Td label="Details" className="text-xs text-ink-300">{h.error_message ?? ""}</Td></tr>
            ))}</tbody>
          </Table>
        )}
      </Card>
      {editing && meta.data && <CameraWizard meta={meta.data} camera={c} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void detail.reload(); void checks.reload(); }} />}
    </>
  );
}
