"use client";
import Link from "next/link";
import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Brain, ShieldCheck } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { dateTime, num, relative } from "@/lib/format";
import { Alert, Badge, Button, ButtonLink, Card, CardHeader, EmptyState, PageHeader, Spinner } from "@/components/ui";
import { CapBadge, PROBLEM, PictureControls, settingText, type Capability, type MonCamera, type Violation } from "@/components/monitoring";
import { ViolationList } from "@/components/ViolationList";
import { CameraStatusBadge, LivePlayer } from "@/components/camera";
import { CameraArrows, type Round } from "@/components/camera-round";
import { AiBoxes, AiChip, useLiveAi } from "@/components/live-ai";

type Change = { id: string; change: object; before: object | null; status: string; message: string | null; created_at: string; by: string | null };
type Data = { camera: MonCamera; canManage: boolean; violations: Violation[]; changes: Change[] };

export default function CameraMonitoring({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi<Data>(`/tenant/monitoring/cameras/${id}`);
  const router = useRouter(), round = useApi<Round>("/tenant/camera-round");
  const ai = useLiveAi([id])[id];
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === "visible") void reload(); }, 15_000); return () => clearInterval(t); }, [reload]);
  if (!data && error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const { camera: c, canManage, violations, changes } = data, q = c.quality;
  const test = async (k: Capability, correct: boolean) => {
    setBusy(true); setMsg(null);
    try { await api(`/tenant/monitoring/cameras/${id}/tests`, { method: "POST", body: { detection: k.key, correct } }); setMsg({ tone: "good", text: correct ? `Saved: ${k.name} works on this camera.` : `Saved: ${k.name} was wrong here. Adjust its rule, then test again.` }); await reload(); }
    catch (e) { setMsg({ tone: "critical", text: errorMessage(e) }); } finally { setBusy(false); }
  };
  const fix = (k: Capability) => k.fix === "teach" ? <ButtonLink variant="ghost" href="/app/hygiene/teach">Teach AI</ButtonLink> : k.fix === "rules" ? <ButtonLink variant="ghost" href={`/app/cameras/${id}/ai`}>Open rules</ButtonLink> : k.fix === "picture" ? <a href="#quality" className="inline-flex min-h-10 items-center px-2 text-sm text-accent-300 hover:text-strong">See picture</a> : null;
  const facts: [string, string][] = [
    ["Measured", q.measuredAt ? `${relative(q.measuredAt)}, ${q.source === "ai" ? "from live video" : "from one photo"}` : "Not yet"],
    ["Video height", q.height ? `${q.height} lines` : "—"],
    ["People in view", q.personPx ? `About ${num(q.personPx)} px tall` : "Not measured yet"],
    ["Brightness", q.brightness === null ? "—" : `${Math.round(q.brightness)} of 255`],
    ["Night picture", q.night === null ? "—" : q.night ? "Yes, without colour" : "No"],
  ];
  return (
    <>
      <Link href="/app/monitoring" className="-mt-2 mb-1 inline-flex min-h-10 items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> All-camera monitoring</Link>
      <PageHeader title={c.name} description={[c.branch, c.location].filter(Boolean).join(" · ")} actions={<><CameraStatusBadge status={c.status} /><Badge tone={c.aiRunning ? "good" : c.aiOn ? "warning" : "neutral"} dot>{c.aiRunning ? "AI running" : c.aiOn ? "AI not running" : "AI off"}</Badge>
        {canManage && <ButtonLink href={`/app/cameras/${id}/ai`}><Brain className="size-4" /> Areas, hours and rules</ButtonLink>}</>} />
      {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card className="overflow-hidden"><div className="relative aspect-video bg-black">
            <LivePlayer cameraId={id} stream="sub" className="size-full" overlay={(size) => <AiBoxes ai={ai} size={size} />} />
            <CameraArrows cameras={round.data?.cameras ?? []} id={id} onGo={(next) => router.push(`/app/monitoring/${next}`)} />
            <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex"><AiChip ai={ai} cameraId={id} manage={canManage} status={c.status} /></div></div></Card>
          <Card>
            <CardHeader title="What AI can check here" description={canManage ? "To test a running check, watch the video above: do the boxes and result match what really happens?" : "The result for each check on this camera."} />
            <ul className="divide-y divide-ink-700">{c.capabilities.map((k) => { const t = c.tests.find((x) => x.detection === k.key); return (
              <li key={k.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
                <div className="min-w-0 flex-1 basis-64"><p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink-100">{k.name} <CapBadge status={k.status} /></p>
                  <p className="mt-1 text-xs text-ink-300">{k.reason}{t ? ` Last test ${dateTime(t.at)}${t.by ? ` by ${t.by}` : ""}: ${t.correct ? "right" : "wrong"}.` : ""}</p></div>
                {canManage && <div className="flex flex-wrap items-center gap-1">{fix(k)}
                  {k.running && k.status !== "model_unavailable" && <>{k.status !== "insufficient_visibility" && <Button variant="secondary" disabled={busy} onClick={() => void test(k, true)} aria-label={`${k.name}: AI is right`}>AI is right</Button>}<Button variant="ghost" disabled={busy} onClick={() => void test(k, false)} aria-label={`${k.name}: AI is wrong`}>AI is wrong</Button></>}</div>}
              </li>); })}</ul>
          </Card>
          <Card><CardHeader title="Latest alerts from this camera" />{violations.length ? <ViolationList items={violations} /> : <EmptyState icon={<ShieldCheck className="size-7" />} title="No alerts from this camera" />}</Card>
        </div>
        <div className="space-y-4">
          <Card id="quality">
            <CardHeader title="Picture quality" action={<Badge tone={q.problems.length ? "serious" : q.known ? "good" : "neutral"} dot>{q.problems.length ? "Problem" : q.known ? "Good" : "Not measured"}</Badge>} />
            <div className="space-y-4 p-5">
              {q.problems.map((p) => <div key={p}><p className="text-sm font-medium text-serious">{PROBLEM[p]?.label ?? p}</p><p className="mt-0.5 text-xs text-ink-300">{PROBLEM[p]?.fix}</p></div>)}
              {q.since && <p className="text-xs text-ink-400">Since {dateTime(q.since)}</p>}
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">{facts.map(([k, v]) => <div key={k} className="contents"><dt className="text-ink-400">{k}</dt><dd className="text-ink-100">{v}</dd></div>)}</dl>
            </div>
          </Card>
          {canManage && <PictureControls cameraId={id} edge={c.connectionMode === "edge"} />}
          {changes.length > 0 && <Card><CardHeader title="Last setting changes" /><ul className="divide-y divide-ink-700">{changes.map((x) => <li key={x.id} className="px-5 py-3 text-xs text-ink-300"><span className="block text-sm text-ink-100">{settingText(x.change)}</span>{dateTime(x.created_at)}{x.by ? `, ${x.by}` : ""}{x.status === "failed" ? `. Not done: ${x.message}` : ""}</li>)}</ul></Card>}
        </div>
      </div>
    </>
  );
}
