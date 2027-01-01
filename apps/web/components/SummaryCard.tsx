"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { Alert, Button, Card, CardHeader, Field, Input } from "@/components/ui";

type Prefs = { at: string; email: boolean; emailInPlan: boolean; emailDelivery: boolean };

/** When the signed-in person gets the summary of the day before. */
export function SummaryCard() {
  const { data, error, setData } = useApi<Prefs>("/tenant/summary/preferences");
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data && location.hash === "#morning-summary") document.getElementById("morning-summary")?.scrollIntoView(); }, [!!data]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ tone: "good", text: done }); } catch (e) { setMsg({ tone: "critical", text: errorMessage(e) }); }
    setBusy(false);
  };
  const box = "flex items-center gap-2.5 text-sm text-ink-100";
  return (
    <Card id="morning-summary" className="scroll-mt-20">
      <CardHeader title="Morning summary" description="Yesterday in one message: checks, alerts, tasks and cameras." />
      <div className="space-y-4 p-5">
        {error && <Alert tone="critical">{error}</Alert>}
        {msg && <div aria-live="polite"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
        {data && <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(() => api("/tenant/summary/preferences", { method: "PUT", body: { at: data.at, email: data.email } }), "Saved."); }}>
          <label className={box}><input type="checkbox" className="size-4 accent-accent-500" checked={data.at !== "off"} onChange={(e) => setData({ ...data, at: e.target.checked ? "08:00" : "off" })} /> Send me the summary every day</label>
          {data.at !== "off" && <>
            <Field label="Time (India time)"><Input type="time" required value={data.at} onChange={(e) => setData({ ...data, at: e.target.value })} /></Field>
            <label className={box}><input type="checkbox" className="size-4 accent-accent-500" checked={data.email} onChange={(e) => setData({ ...data, email: e.target.checked })} /> Also by email</label>
            {data.email && !data.emailInPlan && <p className="text-xs text-ink-400">Email is not included in your company&rsquo;s plan, so it comes in the app and on your phone only.</p>}
            {data.email && data.emailInPlan && !data.emailDelivery && <p className="text-xs text-ink-400">Email delivery is not configured on this installation yet.</p>}
          </>}
          <div className="flex flex-wrap items-center gap-2"><Button disabled={busy}>Save</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(() => api("/tenant/summary/send", { method: "POST" }), "Sent. It is in your notifications, and on devices with phone alerts.")}>Send yesterday&rsquo;s now</Button></div>
        </form>}
        <Link href="/app/summary" className="text-xs text-accent-300 hover:text-strong">Open the daily summary</Link>
      </div>
    </Card>
  );
}
