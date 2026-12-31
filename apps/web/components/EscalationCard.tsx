"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { Alert, Card, CardHeader, Field, Select } from "@/components/ui";

type Escalation = { criticalMin: number | null; highMin: number | null };
const TIMES: [number, string][] = [[5, "5 minutes"], [10, "10 minutes"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [240, "4 hours"]];

/** Company setting: when to tell all Client Admins again about an alert nobody has reacted to. */
export function EscalationCard() {
  const { data, error, setData } = useApi<Escalation>("/tenant/alert-escalation");
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const save = async (next: Escalation) => {
    try { await api("/tenant/alert-escalation", { method: "PUT", body: next }); setData(next); setMsg({ tone: "good", text: "Saved. It applies to alerts from now on." }); }
    catch (e) { setMsg({ tone: "critical", text: errorMessage(e) }); }
  };
  const choose = (label: string, key: keyof Escalation) => data && (
    <Field label={label}>
      <Select value={data[key] ?? ""} onChange={(e) => void save({ ...data, [key]: e.target.value ? Number(e.target.value) : null })}>
        <option value="">Do not escalate</option>
        {data[key] !== null && !TIMES.some(([n]) => n === data[key]) && <option value={data[key]!}>{data[key]} minutes</option>}
        {TIMES.map(([n, l]) => <option key={n} value={n}>After {l}</option>)}
      </Select>
    </Field>);
  return (
    <Card>
      <CardHeader title="If nobody reacts to an alert" description="All Client Admins and the assigned person are told again, once, in the app and by email." />
      <div className="space-y-3 p-5">
        {error && <Alert tone="critical">{error}</Alert>}
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {choose("Critical alerts", "criticalMin")}
        {choose("High alerts", "highMin")}
        <p className="text-xs text-ink-400">Acknowledging, reviewing or closing the alert stops this. People who chose &ldquo;Never email me&rdquo; are told only in the app.</p>
      </div>
    </Card>
  );
}
