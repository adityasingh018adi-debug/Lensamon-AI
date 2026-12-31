"use client";
import Link from "next/link";
import { use, useState } from "react";
import { ArrowLeft, Brain, Maximize2, Pencil } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { dateTime, relative } from "@/lib/format";
import { Alert, Button, ButtonLink, Card, CardHeader, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";
import { CameraStatusBadge, LivePlayer, NoVideo, STATUS, type CameraStatus } from "@/components/camera";
import { AiBoxes, AiChip, useLiveAi } from "@/components/live-ai";
import { CameraWizard } from "../CameraWizard";
import type { Camera, Meta } from "../types";

type Check = { checked_at: string; status: string; latency_ms: number | null; frame_rate: number | null; error_code: string | null; error_message: string | null };

export default function CameraDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useSession();
  const manage = can("cameras.manage");
  const detail = useApi<{ camera: Camera; health: { uptime_24h: number | null; checks_24h: number; avg_latency_ms: number | null } }>(`/tenant/cameras/${id}`);
  const checks = useApi<{ checks: Check[] }>(`/tenant/cameras/${id}/health?hours=24`);
  const meta = useApi<Meta>(manage ? "/tenant/cameras/meta" : null);
  const [hd, setHd] = useState(true);
  const [editing, setEditing] = useState(false);

  const ai = useLiveAi([id])[id];

  if (detail.error) return <Alert tone="critical">{detail.error}</Alert>;
  if (!detail.data) return <Spinner />;
  const { camera: c, health } = detail.data;
  const live = meta.data?.liveVideoAvailable ?? true;

  const fullscreen = () => { void document.getElementById("detail-player")?.requestFullscreen?.().catch(() => {}); };

  return (
    <>
      <Link href="/app/cameras" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-white"><ArrowLeft className="size-3.5" /> Cameras</Link>
      <PageHeader title={c.name} description={[c.branch_name, c.location].filter(Boolean).join(" · ")}
        actions={<>
          <CameraStatusBadge status={c.status} />
          {manage && <ButtonLink variant="secondary" href={`/app/cameras/${c.id}/ai`}><Brain className="size-4" /> AI analysis</ButtonLink>}
          {manage && meta.data && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="size-4" /> Edit</Button>}
        </>} />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="self-start overflow-hidden lg:col-span-2">
          <div id="detail-player" className="relative aspect-video bg-black">
            {live ? <LivePlayer key={`${c.id}-${hd}`} cameraId={c.id} stream={hd ? "main" : "sub"} className="size-full" overlay={(size) => <AiBoxes ai={ai} size={size} />} />
              : <NoVideo>Live video is not enabled on this installation yet.</NoVideo>}
            <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex"><AiChip ai={ai} cameraId={c.id} manage={manage} status={c.status} /></div>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 text-xs text-ink-300">
            <label className="flex items-center gap-2"><input type="checkbox" checked={hd} onChange={(e) => setHd(e.target.checked)} /> Full quality{c.connection_mode === "edge" ? " (starts on request)" : ""}</label>
            <Button variant="ghost" onClick={fullscreen}><Maximize2 className="size-4" /> Full screen</Button>
          </div>
        </Card>
        <Card>
          <CardHeader title="Details" />
          <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-2 px-5 py-4 text-sm">
            <dt className="text-ink-400">Status</dt><dd className="text-ink-100">{STATUS[c.status as CameraStatus]?.help ?? c.status}</dd>
            {c.last_error_message && c.status !== "online" && <><dt className="text-ink-400">Problem</dt><dd className="text-ink-100">{c.last_error_message}</dd></>}
            <dt className="text-ink-400">Last check</dt><dd className="text-ink-100">{relative(c.last_health_check_at)}</dd>
            <dt className="text-ink-400">Last online</dt><dd className="text-ink-100">{relative(c.last_connected_at)}</dd>
            <dt className="text-ink-400">Uptime (24 h)</dt><dd className="text-ink-100">{health.uptime_24h === null ? "No checks yet" : `${health.uptime_24h}% of ${health.checks_24h} checks`}</dd>
            <dt className="text-ink-400">Video</dt><dd className="text-ink-100">{[c.video_codec, c.resolution?.replace("x", "×"), c.fps ? `${c.fps} fps` : null].filter(Boolean).join(" · ") || "—"}</dd>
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

      <Card className="mt-4">
        <CardHeader title="Health checks, last 24 hours" description="Checked about once a minute. Newest first." />
        {!checks.data ? <Spinner /> : checks.data.checks.length === 0 ? <p className="px-5 py-6 text-sm text-ink-400">No health checks have run yet.</p> : (
          <Table>
            <thead><tr><Th>Time</Th><Th>Result</Th><Th className="text-right">Response</Th><Th>Details</Th></tr></thead>
            <tbody>{checks.data.checks.slice(0, 50).map((h) => (
              <tr key={h.checked_at}><Td className="whitespace-nowrap text-xs">{dateTime(h.checked_at)}</Td><Td><CameraStatusBadge status={h.status} /></Td>
                <Td className="text-right tabular-nums text-xs">{h.latency_ms !== null ? `${h.latency_ms} ms` : "—"}</Td><Td className="text-xs text-ink-300">{h.error_message ?? ""}</Td></tr>
            ))}</tbody>
          </Table>
        )}
      </Card>
      {editing && meta.data && <CameraWizard meta={meta.data} camera={c} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void detail.reload(); void checks.reload(); }} />}
    </>
  );
}
