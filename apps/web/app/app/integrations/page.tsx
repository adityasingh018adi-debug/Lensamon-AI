"use client";
import { Cable, Cctv, Mail, MessageCircle, Thermometer, type LucideIcon } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { edgeOnline } from "@/lib/format";
import { Alert, Badge, ButtonLink, Card, PageHeader, Skeleton } from "@/components/ui";

type Ai = { emailDelivery: boolean; plan: { email: boolean } };
type Edge = { devices: { status: string; last_seen_at: string | null }[] };

export default function IntegrationsPage() {
  const ai = useApi<Ai>("/tenant/ai/overview"), cams = useApi<{ cameras: unknown[] }>("/tenant/cameras"), edge = useApi<Edge>("/tenant/edge-devices");
  const error = ai.error ?? cams.error ?? edge.error;
  if (!error && (!ai.data || !cams.data || !edge.data)) return <div className="grid grid-cols-1 gap-4 md:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-40" />)}</div>;
  const n = cams.data?.cameras.length ?? 0, online = edge.data?.devices.filter((d) => edgeOnline(d)).length ?? 0, devices = edge.data?.devices.length ?? 0;
  const mail = ai.data?.plan.email && ai.data.emailDelivery;
  const soon = <Badge>Coming soon</Badge>;
  return (
    <>
      <PageHeader title="Integrations" description="What Lensmon connects to today, and what is planned." />
      {error && <div className="mb-4"><Alert tone="critical">{error}</Alert></div>}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Item icon={Cctv} title="IP cameras and recorders" badge={n ? <Badge tone="good" dot>{n} connected</Badge> : <Badge>None yet</Badge>} action={<ButtonLink variant="secondary" href="/app/cameras">Manage cameras</ButtonLink>}>RTSP and ONVIF cameras, and NVR or DVR channels from Hikvision, Dahua, CP Plus and others. Passwords are stored encrypted and never shown.</Item>
        <Item icon={Cable} title="Edge device" badge={devices ? <Badge tone={online ? "good" : "critical"} dot>{online} of {devices} online</Badge> : <Badge>None yet</Badge>} action={<ButtonLink variant="secondary" href="/app/cameras/edge">Manage devices</ButtonLink>}>A small program on a PC at your site. It sends camera video out safely, so no port has to be opened on your router.</Item>
        <Item icon={Mail} title="Email alerts" badge={mail ? <Badge tone="good" dot>On</Badge> : <Badge>{ai.data?.plan.email ? "Not available on this server" : "Not in your plan"}</Badge>} action={<ButtonLink variant="secondary" href="/app/settings">Choose what you get</ButtonLink>}>Alerts and daily summaries by email. Each person sets the lowest priority they want.</Item>
        <Item icon={MessageCircle} title="WhatsApp alerts" badge={soon}>Needs an approved WhatsApp Business account. Not available yet.</Item>
        <Item icon={Thermometer} title="Temperature sensors" badge={soon}>Automatic readings from fridge and freezer sensors. For now your team types the readings under Food safety. A camera cannot measure temperature.</Item>
      </div>
    </>
  );
}

function Item({ icon: Icon, title, badge, action, children }: { icon: LucideIcon; title: string; badge: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className="flex flex-col p-5">
      <div className="flex flex-wrap items-center gap-3"><Icon className="size-5 text-accent-400" aria-hidden /><h2 className="flex-1 text-sm font-semibold text-strong">{title}</h2>{badge}</div>
      <p className="mb-4 mt-3 text-sm leading-relaxed text-ink-300">{children}</p>
      {action && <div className="mt-auto">{action}</div>}
    </Card>
  );
}
