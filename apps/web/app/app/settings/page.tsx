"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { Alert, Button, Card, CardHeader, Field, Input, PageHeader, Spinner } from "@/components/ui";
import { ChangePasswordCard } from "@/components/ChangePasswordCard";
import { SessionsCard } from "@/components/SessionsCard";
import { MyDataCard, TwoFactorCard } from "@/components/security";
import { SummaryCard } from "@/components/SummaryCard";
import { PhoneAlertsCard } from "@/components/PhoneAlertsCard";
import { AlertEmailCard } from "@/components/AlertEmailCard";
import { EscalationCard } from "@/components/EscalationCard";

type Profile = Record<string, string | null> & { name: string; slug: string };

export default function SettingsPage() {
  const { can, refresh, me } = useSession();
  const edit = can("company.manage");
  const { data, error, reload } = useApi<Profile>("/tenant/profile");
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const fields: [string, string, string][] = [["name", "Company name", "name"], ["legalName", "Legal name", "legal_name"], ["gstin", "GSTIN", "gstin"],
    ["contactName", "Contact person", "contact_name"], ["contactEmail", "Contact email", "contact_email"], ["contactPhone", "Contact phone", "contact_phone"],
    ["addressLine", "Address", "address_line"], ["city", "City", "city"], ["state", "State", "state"], ["pincode", "PIN code", "pincode"]];
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Company profile" description={`Account ID: ${data.slug}`} />
          <form className="space-y-4 p-5" onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api("/tenant/profile", { method: "PATCH", body: Object.fromEntries(new FormData(e.currentTarget)) });
              setMsg({ tone: "good", text: "Company profile saved." });
              await Promise.all([reload(), refresh()]);
            } catch (err) { setMsg({ tone: "critical", text: errorMessage(err) }); } finally { setBusy(false); }
          }}>
            {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
            <fieldset disabled={!edit} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {fields.map(([k, label, col]) => <Field key={k} label={label}><Input name={k} defaultValue={data[col] ?? ""} required={k === "name"} /></Field>)}
            </fieldset>
            {edit ? <Button disabled={busy}>{busy ? "Saving…" : "Save profile"}</Button> : <p className="text-xs text-ink-400">Only Client Admins can edit the company profile.</p>}
          </form>
        </Card>
        <div className="space-y-6"><TwoFactorCard email={me.user.email} /><ChangePasswordCard /><SessionsCard /><PhoneAlertsCard /><SummaryCard /><AlertEmailCard />{edit && <EscalationCard />}<MyDataCard /></div>
      </div>
    </>
  );
}
