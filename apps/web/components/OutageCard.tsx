"use client";
/** "Cameras stopped" message: settings, whether this person gets it on a phone, and what stopped in the last 30 days. */
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Badge, Card, CardHeader, Select } from "@/components/ui";

export type Outage = { branch: string; kind: "video" | "ai"; started_at: string; ended_at: string | null; cameras: number; names: string[] };
export type OutageAlert = { active: boolean; afterMin: number; myPhones: number; canChange: boolean };
const when = (d: string) => new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const lasted = (a: string, b: string | null) => { const m = Math.max(1, Math.round(((b ? new Date(b) : new Date()).getTime() - new Date(a).getTime()) / 60_000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

export function OutageCard({ alert, outages, reload }: { alert: OutageAlert; outages: Outage[]; reload: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async (active: boolean, afterMin: number) => {
    setBusy(true); setErr(null);
    try { await api("/tenant/camera-health/alert", { method: "PUT", body: { active, afterMin } }); await reload(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Card className="mb-4">
      <CardHeader title="Cameras stopped" description="Lensmon tells everyone who looks after a camera when its video stops, and again when it works."
        action={<Badge tone={alert.active ? "good" : "warning"} dot>{alert.active ? "On" : "Off"}</Badge>} />
      <div className="space-y-4 p-5">
        {err && <Alert tone="critical">{err}</Alert>}
        {alert.canChange ? (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm text-ink-200">
            <label className="flex items-center gap-2"><input type="checkbox" checked={alert.active} disabled={busy} onChange={(e) => void save(e.target.checked, alert.afterMin)} /> Send the message</label>
            <label className="flex items-center gap-2">After <Select className="!w-auto" aria-label="Minutes without video" value={alert.afterMin} disabled={busy || !alert.active} onChange={(e) => void save(true, Number(e.target.value))}>
              {[3, 5, 10, 30].map((m) => <option key={m} value={m}>{m} minutes</option>)}</Select> without video</label>
          </div>
        ) : <p className="text-sm text-ink-300">{alert.active ? `You are told after ${alert.afterMin} minutes without video.` : "These messages are turned off."}</p>}
        {alert.active && (alert.myPhones ? <p className="text-sm text-good">Phone alerts are on for you.</p>
          : <Alert tone="warning">Phone alerts are off for you, so you would see this only inside Lensmon. <Link href="/app/settings" className="underline">Turn on phone alerts</Link></Alert>)}
        {outages.length > 0 ? (
          <div><h3 className="mb-2 text-sm font-medium text-ink-100">Last 30 days</h3>
            <ul className="divide-y divide-ink-700/60 rounded-lg border border-ink-700">
              {outages.map((o) => (
                <li key={`${o.branch}${o.kind}${o.started_at}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm">
                  <span className="min-w-0 flex-1 basis-52 text-ink-100">{o.kind === "ai" ? "AI stopped checking " : ""}{o.cameras === 1 ? o.names[0] : `${o.cameras} cameras`} <span className="text-ink-400">{o.branch}</span></span>
                  <span className="text-ink-300">{when(o.started_at)}, for {lasted(o.started_at, o.ended_at)}</span>
                  {!o.ended_at && <Badge tone="critical" dot>Still stopped</Badge>}
                </li>))}
            </ul></div>
        ) : <p className="text-sm text-ink-400">Nothing stopped in the last 30 days since this was turned on.</p>}
      </div>
    </Card>
  );
}
