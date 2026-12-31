"use client";
import Link from "next/link";
import { Brain, ChevronRight } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { relative } from "@/lib/format";
import { Alert, ButtonLink, Card, CardHeader, EmptyState, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";
import { CameraStatusBadge } from "@/components/camera";
import { AiStatusBadge, TYPE_LABEL } from "@/components/ai";
import { AiCheck, StartAll, type Starter } from "./AiCheck";

type Overview = {
  emailDelivery: boolean;
  starter: Starter;
  plan: { active: boolean; status: string | null; types: string[]; email: boolean };
  aiAvailable: boolean;
  model: { name: string; version: string; licence: string } | null;
  cameras: { id: string; name: string; branch_name: string; status: string; ai_enabled: boolean; ai_status: string; ai_status_message: string | null;
    ai_last_seen_at: string | null; active_rules: number; alerts_7d: number }[];
};

export default function AiOverviewPage() {
  const { data, error, reload } = useApi<Overview>("/tenant/ai/overview");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const { plan } = data;
  return (
    <>
      <PageHeader title="AI detection" description="Turn on AI analysis per camera, draw zones and choose what raises an alert."
        actions={<ButtonLink href="/app/ai/site-survey" variant="secondary">PPE &amp; hygiene readiness</ButtonLink>} />
      <div className="mb-4 space-y-3">
        {!data.aiAvailable && <Alert tone="warning">AI analysis is not set up on this Lensmon AI installation yet. Your administrator needs to start the AI service. Rules can be prepared now.</Alert>}
        {!plan.active && <Alert tone="warning">Your subscription is {plan.status ?? "missing"}. AI analysis runs only on an active subscription.</Alert>}
        {plan.active && plan.types.length === 0 && <Alert tone="warning">Your plan does not include AI analysis. <Link className="underline" href="/app/subscription">Upgrade your plan</Link> to use it.</Alert>}
      </div>
      {data.cameras.length > 0 && data.aiAvailable && plan.active && plan.types.length > 0 && (
        <>
          <StartAll cameras={data.cameras} types={plan.types} saved={data.starter} email={plan.email && data.emailDelivery} onDone={reload} />
          <AiCheck cameras={data.cameras} onDone={reload} />
        </>
      )}
      <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="px-5 py-4">
          <div className="text-xs font-medium text-ink-300">Included in your plan</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {plan.types.length ? plan.types.map((t) => <span key={t} className="rounded-md bg-ink-750 px-2 py-0.5 text-xs text-ink-100">{TYPE_LABEL[t] ?? t}</span>)
              : <span className="text-sm text-ink-400">No AI features</span>}
            {plan.email && <span className="rounded-md bg-ink-750 px-2 py-0.5 text-xs text-ink-100">Email alerts</span>}
          </div>
        </Card>
        <Card className="px-5 py-4">
          <div className="text-xs font-medium text-ink-300">Detection model</div>
          <div className="mt-2 text-sm text-ink-100">{data.model ? `${data.model.name} ${data.model.version}` : "Not reported yet (the AI service registers it when it starts)"}</div>
          {data.model && <div className="mt-0.5 text-xs text-ink-400">Licence: {data.model.licence}. Detects people and vehicles. No face recognition.</div>}
        </Card>
      </div>
      <Card>
        <CardHeader title="Cameras" description="AI reads the camera's sub-stream through the video gateway, about two frames a second." />
        {data.cameras.length === 0 ? (
          <EmptyState icon={<Brain className="size-6" />} title="No cameras yet" action={<ButtonLink href="/app/cameras">Add a camera</ButtonLink>}>Add a camera first, then set up AI for it here.</EmptyState>
        ) : (
          <Table>
            <thead><tr><Th>Camera</Th><Th>Camera status</Th><Th>AI</Th><Th className="text-right">Active rules</Th><Th className="text-right">Alerts (7 days)</Th><Th>Last analysed</Th><Th /></tr></thead>
            <tbody>
              {data.cameras.map((c) => (
                <tr key={c.id} className="hover:bg-ink-800/60">
                  <Td><Link href={`/app/cameras/${c.id}/ai`} className="font-medium text-ink-100 hover:text-white">{c.name}</Link><div className="text-xs text-ink-400">{c.branch_name}</div></Td>
                  <Td><CameraStatusBadge status={c.status} /></Td>
                  <Td><AiStatusBadge enabled={c.ai_enabled} status={c.ai_status} message={c.ai_status_message} />
                    {c.ai_enabled && c.ai_status === "error" && c.ai_status_message && <div className="mt-1 max-w-56 text-xs text-ink-400">{c.ai_status_message}</div>}</Td>
                  <Td className="text-right tabular-nums">{c.active_rules}</Td>
                  <Td className="text-right tabular-nums">{c.alerts_7d}</Td>
                  <Td className="text-xs">{c.ai_enabled ? relative(c.ai_last_seen_at) : "—"}</Td>
                  <Td className="text-right"><Link href={`/app/cameras/${c.id}/ai`} className="inline-flex items-center text-xs text-accent-300 hover:text-white">Set up <ChevronRight className="size-3.5" /></Link></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
