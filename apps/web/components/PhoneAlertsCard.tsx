"use client";
import { useCallback, useEffect, useState } from "react";
import { BellRing, Download, Trash2 } from "lucide-react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { relative } from "@/lib/format";
import { canInstall, installApp, onInstallChange, pushState, thisDevice, turnOffHere, turnOn, type PushState } from "@/lib/push";
import { useSession } from "@/lib/session";
import { useApi } from "@/lib/useApi";
import { Alert, Badge, Button, Card, CardHeader, Field, Select } from "@/components/ui";

type Data = { publicKey: string; minPriority: string; devices: { id: string; label: string; created_at: string; last_ok_at: string | null; last_error: string | null }[] };
const text = (e: unknown) => (e instanceof ApiError || !(e instanceof Error) || e.name === "TypeError" ? errorMessage(e) : e.message);

/** The signed-in person's own phones and computers that get alerts. */
export function PhoneAlertsCard() {
  const { me } = useSession();
  const { data, error, reload, setData } = useApi<Data>("/tenant/push");
  const [local, setState] = useState<PushState | null>(null);
  const [install, setInstall] = useState(false);
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  // The server drops a device its push service no longer knows, or one removed from elsewhere.
  const state = local === "on" && data && !data.devices.some((d) => d.id === thisDevice(me.user.id)) ? "off" : local;
  const refused = testing && state === "off" && local === "on";
  const check = useCallback(async () => setState(await pushState(me.user.id).catch(() => "unsupported" as const)), [me.user.id]);
  // The bell links here; the page fills in after it opened, so the browser cannot jump by itself.
  useEffect(() => { if (location.hash === "#phone-alerts") document.getElementById("phone-alerts")?.scrollIntoView(); }, [data]);
  useEffect(() => { void check(); setInstall(canInstall()); return onInstallChange(() => setInstall(canInstall())); }, [check]);
  const run = async (fn: () => Promise<string>) => {
    setBusy(true); setMsg(null);
    try { setMsg({ tone: "good", text: await fn() }); } catch (e) { setMsg({ tone: "critical", text: text(e) }); }
    await Promise.all([reload(), check()]); setBusy(false);
  };
  return (
    <Card id="phone-alerts" className="scroll-mt-20">
      <CardHeader title="Phone alerts" description="A message on your phone or computer when something happens, even when Lensmon is closed." />
      <div className="space-y-4 p-5">
        {error && <Alert tone="critical">{error}</Alert>}
        {msg && !refused && <div aria-live="polite"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
        {refused && <Alert tone="warning">This device did not accept the message, so it was removed. Turn alerts on again.</Alert>}
        {state === "iphone-install" && <Alert>On iPhone and iPad, install Lensmon first: in Safari tap <b>Share</b>, then <b>Add to Home Screen</b>. Open Lensmon from the new icon and come back here. Needs iOS 16.4 or newer.</Alert>}
        {state === "unsupported" && <Alert>This browser cannot show alerts. Use Chrome, Edge, Firefox or Safari, and not a private window.</Alert>}
        {state === "blocked" && <Alert tone="warning">Notifications are blocked for this site. Allow them in the browser&rsquo;s site settings, then open this page again.</Alert>}
        <div className="flex flex-wrap gap-2">
          {data && state === "off" && <Button disabled={busy} onClick={() => void run(async () => { await turnOn(me.user.id, data.publicKey); return "Alerts are on. Now send a test to see one."; })}><BellRing className="size-4" /> {busy ? "Turning on…" : "Turn on for this device"}</Button>}
          {!!data?.devices.length && <Button variant="secondary" disabled={busy} onClick={() => void run(async () => { await api("/tenant/push/test", { method: "POST" }); setTimeout(() => void reload(), 9000); setTesting(true); return "Test sent. It arrives within about 10 seconds."; })}>Send a test</Button>}
          {install && <Button variant="secondary" onClick={() => void installApp()}><Download className="size-4" /> Install the app</Button>}
        </div>
        {!!data?.devices.length && (
          <ul className="divide-y divide-ink-700/60 rounded-lg border border-ink-700">
            {data.devices.map((d) => (
              <li key={d.id} className="flex items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1"><div className="truncate text-sm text-ink-100">{d.label}{d.id === thisDevice(me.user.id) ? " (this device)" : ""}</div>
                  <div className="text-xs text-ink-400">{d.last_error ? d.last_error : d.last_ok_at ? `Last alert ${relative(d.last_ok_at)}` : "No alert sent yet"}</div></div>
                {d.last_error ? <Badge tone="warning" dot>Problem</Badge> : <Badge tone="good" dot>On</Badge>}
                <button className="rounded-md p-2 text-ink-300 hover:bg-ink-750 hover:text-strong" disabled={busy} aria-label={`Turn off for ${d.label}`} title="Turn off"
                  onClick={() => void run(async () => {
                    await api(`/tenant/push/devices/${d.id}`, { method: "DELETE" });
                    if (thisDevice(me.user.id) === d.id) await turnOffHere();
                    return `Alerts are off for ${d.label}.`;
                  })}><Trash2 className="size-4" /></button>
              </li>
            ))}
          </ul>
        )}
        {data && <Field label="Camera alerts to send" hint="Tasks, late reminders and alerts given to you are always sent.">
          <Select value={data.minPriority} onChange={async (e) => {
            const minPriority = e.target.value;
            try { await api("/tenant/push/preferences", { method: "PUT", body: { minPriority } }); setData({ ...data, minPriority }); setMsg({ tone: "good", text: "Saved." }); }
            catch (x) { setMsg({ tone: "critical", text: errorMessage(x) }); }
          }}>
            <option value="critical">Critical only</option><option value="high">High and critical</option><option value="medium">Medium and above</option><option value="low">All priorities</option>
          </Select></Field>}
        <p className="text-xs text-ink-400">The message shows on the lock screen without a photo. Signing out turns alerts off on that device.</p>
      </div>
    </Card>
  );
}
