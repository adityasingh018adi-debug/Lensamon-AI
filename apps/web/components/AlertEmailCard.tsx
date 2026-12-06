"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { Alert, Card, CardHeader, Field, Select } from "@/components/ui";

type Prefs = { alertEmailMinPriority: string; emailDelivery: boolean; emailInPlan: boolean };
const OPTIONS: [string, string][] = [["critical", "Critical only"], ["high", "High and critical"], ["medium", "Medium and above"], ["low", "All priorities"], ["none", "Never email me"]];

/** The signed-in user's own alert-email threshold. In-app notifications are always on. */
export function AlertEmailCard() {
  const { data, error, setData } = useApi<Prefs>("/tenant/notification-preferences");
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  return (
    <Card>
      <CardHeader title="Alert emails" description="Which AI alerts are emailed to you. In-app notifications are always on." />
      <div className="space-y-3 p-5">
        {error && <Alert tone="critical">{error}</Alert>}
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {data && (
          <>
            <Field label="Email me about" hint="Only for cameras you can see, and only for rules set to send email.">
              <Select value={data.alertEmailMinPriority} onChange={async (e) => {
                const v = e.target.value;
                try {
                  await api("/tenant/notification-preferences", { method: "PUT", body: { alertEmailMinPriority: v } });
                  setData({ ...data, alertEmailMinPriority: v }); setMsg({ tone: "good", text: "Saved." });
                } catch (x) { setMsg({ tone: "critical", text: errorMessage(x) }); }
              }}>{OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
            </Field>
            {!data.emailInPlan && <p className="text-xs text-ink-400">Email alerts are not included in your company&rsquo;s plan, so this setting has no effect yet.</p>}
            {data.emailInPlan && !data.emailDelivery && <p className="text-xs text-ink-400">Email delivery is not configured on this installation yet.</p>}
          </>
        )}
      </div>
    </Card>
  );
}
