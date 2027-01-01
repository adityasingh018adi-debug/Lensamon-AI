"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { dateTime, humanize } from "@/lib/format";
import { Alert, Button, Card, CardHeader, Input, PageHeader, Spinner } from "@/components/ui";
import { ChangePasswordCard } from "@/components/ChangePasswordCard";
import { SessionsCard } from "@/components/SessionsCard";
import { MyDataCard, TwoFactorCard } from "@/components/security";

type S = { key: string; value: number; description: string; updated_at: string };

export default function SettingsPage() {
  const { me } = useSession();
  const { data, error, reload } = useApi<{ settings: S[] }>("/platform/settings");
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const groups = Object.groupBy(data.settings, (s) => s.key.split(".")[0]!);
  return (
    <>
      <PageHeader title="Platform settings" description="Platform-wide defaults. Changes take effect within 30 seconds." />
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {Object.entries(groups).map(([g, items]) => (
          <Card key={g}>
            <CardHeader title={humanize(g)} />
            <ul className="divide-y divide-ink-700/60">
              {items!.map((s) => (
                <li key={s.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                  <div className="min-w-0 flex-1 basis-60">
                    <div className="text-sm text-ink-100">{s.description}</div>
                    <div className="break-words font-mono text-[11px] text-ink-400">{s.key} · updated {dateTime(s.updated_at)}</div>
                  </div>
                  <form className="flex gap-2" onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await api(`/platform/settings/${s.key}`, { method: "PUT", body: { value: Number(new FormData(e.currentTarget).get("v")) } });
                      setMsg({ tone: "good", text: `Saved ${s.key}.` });
                      await reload();
                    } catch (err) { setMsg({ tone: "critical", text: errorMessage(err) }); }
                  }}>
                    <Input name="v" type="number" min={0} defaultValue={s.value} className="w-24 text-right" aria-label={s.key} />
                    <Button variant="secondary">Save</Button>
                  </form>
                </li>
              ))}
            </ul>
          </Card>
        ))}
        <TwoFactorCard email={me.user.email} />
        <ChangePasswordCard />
        <SessionsCard />
        <MyDataCard />
      </div>
    </>
  );
}
