"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Copy, KeyRound, Pencil, Plus, Router, ShieldOff } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { edgeOnline, relative } from "@/lib/format";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td, Th } from "@/components/ui";
import { keepRunning, updateAgent, WindowsSteps } from "./WindowsSteps";
import { CopyBlock } from "./CopyBlock";

type Device = { id: string; name: string; branch_id: string; branch_name: string; status: string; agent_version: string | null; hostname: string | null;
  last_seen_at: string | null; enrollment_expires_at: string | null; created_at: string; cameras: number };
type Enrollment = { name: string; code: string; apiUrl: string };

const IMAGE = process.env.NEXT_PUBLIC_EDGE_DOCKER_IMAGE ?? "lensmon-edge:1.0.0";

export default function EdgeDevicesPage() {
  const { data, error, reload } = useApi<{ devices: Device[] }>("/tenant/edge-devices");
  const [os, setOs] = useState<"windows" | "docker">("windows");
  const meta = useApi<{ branches: { id: string; name: string }[] }>("/tenant/cameras/meta");
  const [creating, setCreating] = useState(false);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [renaming, setRenaming] = useState<Device | null>(null);
  const [revoking, setRevoking] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true); setFormError(null);
    try { const r = await fn(); await reload(); return r; } catch (e) { setFormError(errorMessage(e)); } finally { setBusy(false); }
  }

  if (error) return <Alert tone="critical">{error}</Alert>;
  return (
    <>
      <Link href="/app/cameras" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Cameras</Link>
      <PageHeader title="Edge devices"
        description="A small always-on computer at a site that connects that site's cameras and NVRs to Lensmon AI. It only makes outgoing connections, so no port forwarding is needed."
        actions={<Button onClick={() => { setFormError(null); setCreating(true); }} disabled={!meta.data?.branches.length}><Plus className="size-4" /> Add Edge device</Button>} />
      <Card>
        {!data ? <Spinner /> : data.devices.length === 0 ? (
          <EmptyState icon={<Router className="size-8" />} title="No Edge devices yet" action={meta.data?.branches.length ? <Button onClick={() => setCreating(true)}><Plus className="size-4" /> Add your first Edge device</Button> : undefined}>
            Install the Lensmon Edge agent on a computer at the site (any 64-bit Linux machine with Docker, kept on 24×7), then enrol it with a one-time code.
          </EmptyState>
        ) : (
          <Table stack>
            <thead><tr><Th>Device</Th><Th>Branch</Th><Th>Status</Th><Th className="text-right">Cameras</Th><Th>Last contact</Th><Th>Version</Th><Th></Th></tr></thead>
            <tbody>{data.devices.map((d) => (
              <tr key={d.id}>
                <Td><div className="text-ink-100">{d.name}</div>{d.hostname && <div className="text-xs text-ink-400">{d.hostname}</div>}</Td>
                <Td label="Branch">{d.branch_name}</Td>
                <Td label="Status">{d.status === "pending" ? <Badge tone="accent" dot>Waiting to enrol</Badge> : edgeOnline(d) ? <Badge tone="good" dot>Online</Badge> : <Badge tone="critical" dot>Offline</Badge>}
                  {d.status === "pending" && d.enrollment_expires_at && <div className="mt-1 text-xs text-ink-400">Code expires {relative(d.enrollment_expires_at)}</div>}</Td>
                <Td label="Cameras" className="text-right tabular-nums">{d.cameras}</Td>
                <Td label="Last contact" className="text-xs">{relative(d.last_seen_at)}</Td>
                <Td label="Version" className="text-xs">{d.agent_version ?? "—"}</Td>
                <Td className="whitespace-nowrap text-right">
                  <Button variant="ghost" title="New enrolment code" aria-label={`New enrolment code for ${d.name}`}
                    onClick={async () => { const r = await run(() => api<{ enrollmentCode: string; apiUrl: string }>(`/tenant/edge-devices/${d.id}/enrollment-code`, { method: "POST" })); if (r) setEnrollment({ name: d.name, code: r.enrollmentCode, apiUrl: r.apiUrl }); }}>
                    <KeyRound className="size-4" /></Button>
                  <Button variant="ghost" aria-label={`Rename ${d.name}`} onClick={() => { setFormError(null); setRenaming(d); }}><Pencil className="size-4" /></Button>
                  <Button variant="ghost" aria-label={`Revoke ${d.name}`} onClick={() => { setFormError(null); setRevoking(d); }}><ShieldOff className="size-4 text-critical" /></Button>
                </Td>
              </tr>
            ))}</tbody>
          </Table>
        )}
      </Card>

      {!!data?.devices.length && (
        <Card className="mt-4"><div className="space-y-3 p-5">
          <h2 className="text-base font-semibold text-strong">Keep a Windows PC running 24 hours</h2>
          <p className="text-sm text-ink-300">For a PC you set up before: run this once in PowerShell as Administrator. Without it, Windows stops Lensmon after 3 days and may put the PC to sleep. Then keep the PC plugged in.</p>
          <CopyBlock label="Keep running commands" text={keepRunning.join("\n")} />
        </div></Card>
      )}
      {!!data?.devices.length && (
        <Card className="mt-4"><div className="space-y-3 p-5">
          <h2 className="text-base font-semibold text-strong">Update Lensmon on a Windows PC</h2>
          <p className="text-sm text-ink-300">Version 1.1.0 or newer is needed to change camera picture settings from Lensmon. Run this in PowerShell as Administrator. Video stops for about 20 seconds and comes back by itself.</p>
          <CopyBlock label="Update commands" text={updateAgent} />
        </div></Card>
      )}

      <Modal open={creating} title="Add Edge device" onClose={() => setCreating(false)}>
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const r = await run(() => api<{ device: { name: string }; enrollmentCode: string; apiUrl: string }>("/tenant/edge-devices", { method: "POST", body: { name: f.get("name"), branchId: f.get("branchId") } }));
          if (r) { setCreating(false); setEnrollment({ name: r.device.name, code: r.enrollmentCode, apiUrl: r.apiUrl }); }
        }}>
          {formError && <Alert tone="critical">{formError}</Alert>}
          <Field label="Name"><Input name="name" required maxLength={120} placeholder="e.g. Warehouse server room" /></Field>
          <Field label="Branch" hint="Cameras at this branch can be connected through it."><Select name="branchId">{meta.data?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setCreating(false)}>Cancel</Button><Button disabled={busy}>Create &amp; get code</Button></div>
        </form>
      </Modal>

      <Modal open={!!enrollment} title={`Enrol ${enrollment?.name ?? ""}`} onClose={() => setEnrollment(null)} width="max-w-2xl">
        {enrollment && <div className="space-y-4 text-sm text-ink-200">
          <Alert tone="warning">This code is shown only once and expires in 24 hours. It can be used once.</Alert>
          <div className="rounded-lg border border-accent-500/40 bg-accent-500/8 p-4 text-center">
            <div className="text-xs text-ink-300">Enrolment code</div>
            <div className="mt-1 font-mono text-2xl font-semibold tracking-wider text-strong">{enrollment.code}</div>
          </div>
          <div className="flex gap-1 border-b border-ink-700" role="tablist" aria-label="Site computer">
            {([["windows", "Windows PC (e.g. the SmartPSS computer)"], ["docker", "Linux / Docker"]] as const).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={os === k} onClick={() => setOs(k)}
                className={os === k ? "-mb-px border-b-2 border-accent-500 px-3 py-2 text-xs font-medium text-strong" : "px-3 py-2 text-xs text-ink-400 hover:text-strong"}>{label}</button>
            ))}
          </div>
          {os === "windows" ? <WindowsSteps apiUrl={enrollment.apiUrl} code={enrollment.code} /> : <div>
            <p className="mb-2 font-medium text-strong">On the site computer, with Docker installed, run:</p>
            <CopyBlock label="Docker command" text={`docker run -d --name lensmon-edge --restart unless-stopped --network host \\\n  -e LENSMON_API_URL=${enrollment.apiUrl} \\\n  -e LENSMON_ENROLL_CODE=${enrollment.code} \\\n  -v lensmon-edge:/data ${IMAGE}`} />
            <p className="mt-2 text-xs text-ink-400">Without Docker (Node.js 20+ and ffmpeg installed): <code className="text-ink-200">lensmon-edge enroll --api {enrollment.apiUrl} --code {enrollment.code}</code>, then <code className="text-ink-200">lensmon-edge run</code>.</p>
          </div>}
          <p className="text-xs text-ink-300">The device appears as Online here within a minute. Then add cameras and choose this device as their connection.</p>
          <div className="flex justify-end"><Button onClick={() => setEnrollment(null)}>Done</Button></div>
        </div>}
      </Modal>

      <Modal open={!!renaming} title="Rename Edge device" onClose={() => setRenaming(null)}>
        <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); const name = new FormData(e.currentTarget).get("name"); const ok = await run(() => api(`/tenant/edge-devices/${renaming!.id}`, { method: "PATCH", body: { name } })); if (ok !== undefined) setRenaming(null); }}>
          {formError && <Alert tone="critical">{formError}</Alert>}
          <Field label="Name"><Input name="name" defaultValue={renaming?.name} required maxLength={120} /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setRenaming(null)}>Cancel</Button><Button disabled={busy}>Save</Button></div>
        </form>
      </Modal>

      <Modal open={!!revoking} title="Revoke Edge device" onClose={() => setRevoking(null)}>
        <div className="space-y-4 text-sm">
          {formError && <Alert tone="critical">{formError}</Alert>}
          <p className="text-ink-200">Revoke <b className="text-strong">{revoking?.name}</b>? It is disconnected immediately and can no longer send video or receive camera details.
            {revoking && revoking.cameras > 0 && <> Its <b className="text-strong">{revoking.cameras}</b> camera{revoking.cameras === 1 ? "" : "s"} will go offline until moved to another device.</>}</p>
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setRevoking(null)}>Cancel</Button>
            <Button variant="danger" disabled={busy} onClick={async () => { const ok = await run(() => api(`/tenant/edge-devices/${revoking!.id}/revoke`, { method: "POST" })); if (ok !== undefined) setRevoking(null); }}>Revoke device</Button></div>
        </div>
      </Modal>
    </>
  );
}
