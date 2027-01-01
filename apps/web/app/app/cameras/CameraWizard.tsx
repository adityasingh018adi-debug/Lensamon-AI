"use client";
/**
 * Add / edit camera wizard: where the camera is → how to connect → test → save.
 * Direct cameras are tested from the cloud before saving; Edge cameras are tested on site by
 * their Edge device. Passwords are sent once and never shown again.
 */
import Link from "next/link";
import { useMemo, useState } from "react";
import { CheckCircle2, CircleX, Globe, Router, MinusCircle } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button, Field, Input, Modal, Select, cx } from "@/components/ui";
import { STEP_LABEL, type Camera, type Meta, type ProbeReport } from "./types";

type Form = {
  name: string; branchId: string; location: string; connectionMode: "direct" | "edge"; edgeDeviceId: string;
  brand: string; channel: string; host: string; rtspPort: string; rtspPath: string; rtspSubPath: string; onvifPort: string;
  rtspTransport: "tcp" | "udp"; username: string; password: string;
};

const fromCamera = (c: Camera): Form => ({
  name: c.name, branchId: c.branch_id, location: c.location ?? "", connectionMode: c.connection_mode, edgeDeviceId: c.edge_device_id ?? "",
  brand: c.protocol === "onvif" ? "onvif" : "custom", channel: "1", host: c.host ?? "", rtspPort: String(c.rtsp_port ?? 554),
  rtspPath: c.rtsp_path ?? "", rtspSubPath: c.rtsp_sub_path ?? "", onvifPort: c.onvif_port ? String(c.onvif_port) : "",
  rtspTransport: c.rtsp_transport ?? "tcp", username: "", password: "",
});

function parseRtspUrl(raw: string) {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "rtsp:" && u.protocol !== "rtsps:") return null;
    return { host: u.hostname.replace(/^\[|\]$/g, ""), port: u.port || "554", path: `${u.pathname}${u.search}`,
      username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
  } catch { return null; }
}

export function CameraWizard({ meta, camera, onClose, onSaved }: { meta: Meta; camera?: Camera; onClose: () => void; onSaved: () => void }) {
  const editing = !!camera;
  const [step, setStep] = useState(0);
  const [f, setF] = useState<Form>(() => camera ? fromCamera(camera) : {
    name: "", branchId: meta.branches[0]?.id ?? "", location: "", connectionMode: meta.edgeDevices.length ? "edge" : "direct",
    edgeDeviceId: "", brand: "hikvision", channel: "1", host: "", rtspPort: "554", rtspPath: "", rtspSubPath: "", onvifPort: "80",
    rtspTransport: "tcp", username: "", password: "",
  });
  const [paste, setPaste] = useState("");
  const [report, setReport] = useState<ProbeReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const on = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set(k, e.target.value as never);

  const devices = meta.edgeDevices.filter((d) => d.branch_id === f.branchId);
  const template = meta.templates.find((t) => t.id === f.brand);
  const isOnvif = f.brand === "onvif";
  const isCustom = f.brand === "custom";
  const previewMain = template && !isCustom ? template.main.replaceAll("{ch}", f.channel || "1") : f.rtspPath;

  const body = useMemo(() => {
    const b: Record<string, unknown> = {
      connectionMode: f.connectionMode, protocol: isOnvif ? "onvif" : "rtsp", host: f.host.trim(), rtspPort: Number(f.rtspPort) || 554,
      rtspTransport: f.rtspTransport,
      vendorTemplate: isOnvif || isCustom ? null : f.brand, channel: isOnvif || isCustom ? null : Number(f.channel) || 1,
      rtspPath: isCustom ? f.rtspPath.trim() || null : null, rtspSubPath: isCustom ? f.rtspSubPath.trim() || null : null,
      onvifPort: isOnvif ? Number(f.onvifPort) || 80 : null,
      edgeDeviceId: f.connectionMode === "edge" ? f.edgeDeviceId || null : null,
    };
    if (f.username || !editing) b.username = f.username;
    if (f.password) b.password = f.password;
    return b;
  }, [f, isOnvif, isCustom, editing]);

  function applyPaste() {
    const p = parseRtspUrl(paste);
    if (!p) { setError("That doesn't look like an rtsp:// address."); return; }
    setError(null);
    setF((s) => ({ ...s, brand: "custom", host: p.host, rtspPort: p.port, rtspPath: p.path, username: p.username || s.username, password: p.password || s.password }));
    setPaste("");
  }

  const step0Valid = f.name.trim() && f.branchId && (f.connectionMode === "direct" || f.edgeDeviceId);
  const step1Valid = f.host.trim() && (!isCustom || f.rtspPath.trim());

  async function runTest() {
    setBusy(true); setError(null); setReport(null);
    try {
      const r = await api<{ report: ProbeReport }>("/tenant/cameras/test", { method: "POST", body: { ...body, ...(editing ? { cameraId: camera!.id } : {}) } });
      setReport(r.report);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  async function save() {
    setBusy(true); setError(null);
    try {
      const payload = { ...body, name: f.name.trim(), branchId: f.branchId, location: f.location.trim() || null };
      if (editing) await api(`/tenant/cameras/${camera!.id}`, { method: "PATCH", body: { ...payload, aiEnabled: camera!.ai_enabled, tags: camera!.tags } });
      else await api("/tenant/cameras", { method: "POST", body: payload });
      onSaved();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  const steps = ["Location", "Connection", f.connectionMode === "direct" ? "Test" : "Review"];

  return (
    <Modal open title={editing ? `Edit ${camera!.name}` : "Add camera"} onClose={onClose} width="max-w-2xl">
      <ol className="mb-5 flex items-center gap-2 text-xs" aria-label="Steps">
        {steps.map((s, i) => (
          <li key={s} className="flex items-center gap-2">
            <span className={cx("flex size-5 items-center justify-center rounded-full font-semibold", i <= step ? "bg-accent-500 text-white" : "bg-ink-700 text-ink-300")}>{i + 1}</span>
            <span className={i === step ? "text-strong" : "text-ink-400"}>{s}</span>
            {i < steps.length - 1 && <span className="h-px w-6 bg-ink-600" aria-hidden />}
          </li>
        ))}
      </ol>
      {error && <div className="mb-4"><Alert tone="critical">{error}</Alert></div>}

      {step === 0 && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Camera name"><Input value={f.name} onChange={on("name")} maxLength={120} placeholder="e.g. Main gate" autoFocus /></Field>
            <Field label="Branch">
              <Select value={f.branchId} onChange={(e) => setF((p) => ({ ...p, branchId: e.target.value, edgeDeviceId: "" }))}>
                {meta.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Location within the branch (optional)"><Input value={f.location} onChange={on("location")} maxLength={160} placeholder="e.g. Loading bay, facing north" /></Field>
          <fieldset>
            <legend className="mb-2 text-xs font-medium text-ink-200">How can Lensmon AI reach this camera?</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {([
                ["edge", Router, "Through a Lensmon Edge device", "Recommended. For cameras and NVRs on the site's own network. No port forwarding needed."],
                ["direct", Globe, "Directly over the internet", "Only if the camera has a public address or port forwarding is set up. Private addresses are refused."],
              ] as const).map(([mode, Icon, title, desc]) => (
                <label key={mode} className={cx("cursor-pointer rounded-lg border p-3 text-sm", f.connectionMode === mode ? "border-accent-500 bg-accent-500/8" : "border-ink-600 hover:border-ink-400")}>
                  <input type="radio" name="mode" className="sr-only" checked={f.connectionMode === mode} onChange={() => set("connectionMode", mode)} />
                  <span className="flex items-center gap-2 font-medium text-strong"><Icon className="size-4 text-accent-400" aria-hidden />{title}</span>
                  <span className="mt-1 block text-xs leading-relaxed text-ink-300">{desc}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {f.connectionMode === "edge" && (devices.length ? (
            <Field label="Edge device at this branch">
              <Select value={f.edgeDeviceId} onChange={on("edgeDeviceId")}>
                <option value="">Choose…</option>
                {devices.map((d) => <option key={d.id} value={d.id}>{d.name}{d.status === "pending" ? " (not enrolled yet)" : ""}</option>)}
              </Select>
            </Field>
          ) : (
            <Alert tone="warning">This branch has no Edge device yet. <Link href="/app/cameras/edge" className="underline">Set one up</Link> first, or connect the camera directly.</Alert>
          ))}
        </div>
      )}

      {step === 1 && (
        <div className="space-y-4">
          <details className="rounded-lg border border-ink-700 bg-ink-900/50 p-3 text-sm">
            <summary className="cursor-pointer text-ink-200">Have a full rtsp:// address? Paste it here</summary>
            <div className="mt-3 flex gap-2">
              <Input value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="rtsp://user:pass@203.0.113.10:554/Streaming/Channels/101" aria-label="RTSP address" />
              <Button type="button" variant="secondary" onClick={applyPaste} disabled={!paste}>Use</Button>
            </div>
            <p className="mt-2 text-xs text-ink-400">The username and password are moved into the secure fields and are not stored in the address.</p>
          </details>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Camera / NVR brand">
              <Select value={f.brand} onChange={on("brand")}>
                <option value="onvif">Auto-detect with ONVIF</option>
                {meta.templates.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </Select>
            </Field>
            <Field label={f.connectionMode === "edge" ? "Camera IP on the site network" : "Public IP or host name"}>
              <Input value={f.host} onChange={on("host")} placeholder={f.connectionMode === "edge" ? "192.168.1.64" : "cam.example.com"} spellCheck={false} />
            </Field>
            {isOnvif && <Field label="ONVIF port" hint="Usually 80, 8000 or 8080."><Input type="number" value={f.onvifPort} onChange={on("onvifPort")} /></Field>}
            <Field label="RTSP port" hint="Usually 554."><Input type="number" value={f.rtspPort} onChange={on("rtspPort")} /></Field>
            {template && !isCustom && (
              <Field label="Channel" hint="1 for a single camera; the NVR channel number otherwise."><Input type="number" min={1} max={256} value={f.channel} onChange={on("channel")} /></Field>
            )}
            {isCustom && <>
              <Field label="Main stream path" hint="The part after the port."><Input value={f.rtspPath} onChange={on("rtspPath")} placeholder="/stream1" spellCheck={false} /></Field>
              <Field label="Sub-stream path (optional)" hint="Lower quality, used for the live grid."><Input value={f.rtspSubPath} onChange={on("rtspSubPath")} placeholder="/stream2" spellCheck={false} /></Field>
            </>}
            <Field label="Username"><Input value={f.username} onChange={on("username")} autoComplete="off" spellCheck={false} placeholder={editing && camera!.has_credentials ? "Leave blank to keep" : ""} /></Field>
            <Field label="Password" hint={editing && camera!.has_credentials ? "Leave blank to keep the saved password." : "Stored encrypted. Never shown again."}>
              <Input type="password" value={f.password} onChange={on("password")} autoComplete="new-password" />
            </Field>
          </div>
          {template && !isCustom && <p className="text-xs text-ink-400">Stream path: <code className="text-ink-200">{previewMain}</code>{template.note ? ` · ${template.note}` : ""} · These are the brand's usual defaults; the test confirms them.</p>}
          <details className="text-xs text-ink-400"><summary className="cursor-pointer">Advanced</summary>
            <div className="mt-2 w-48"><Field label="RTSP transport"><Select value={f.rtspTransport} onChange={on("rtspTransport")}><option value="tcp">TCP (recommended)</option><option value="udp">UDP</option></Select></Field></div>
          </details>
        </div>
      )}

      {step === 2 && f.connectionMode === "direct" && (
        <div className="space-y-4">
          {!report && !busy && <p className="text-sm text-ink-300">Lensmon AI will connect to <b className="text-strong">{f.host}</b> and check the login and video streams. This takes a few seconds.</p>}
          {busy && !report && <p className="text-sm text-ink-300">Testing the connection…</p>}
          {report && <TestReport report={report} />}
          <div className="flex gap-2"><Button type="button" variant="secondary" onClick={runTest} disabled={busy}>{report ? "Test again" : "Run test"}</Button></div>
        </div>
      )}
      {step === 2 && f.connectionMode === "edge" && (
        <div className="space-y-3 text-sm text-ink-200">
          <p>The Edge device <b className="text-strong">{devices.find((d) => d.id === f.edgeDeviceId)?.name}</b> will connect to <b className="text-strong">{f.host}</b> on the site network, check it, and start sending video.</p>
          <p className="text-ink-300">Its status appears on the Cameras page within about a minute of saving. If it shows a problem, edit the camera and correct the details.</p>
        </div>
      )}

      <div className="mt-4 flex justify-between border-t border-ink-700 pt-4">
        <Button type="button" variant="ghost" onClick={step === 0 ? onClose : () => setStep(step - 1)}>{step === 0 ? "Cancel" : "Back"}</Button>
        {step < 2 ? (
          <Button type="button" disabled={step === 0 ? !step0Valid : !step1Valid}
            onClick={() => { setError(null); setStep(step + 1); if (step === 1 && f.connectionMode === "direct") { setReport(null); void runTest(); } }}>Continue</Button>
        ) : (
          <div className="flex gap-2">
            {f.connectionMode === "direct" && report && !report.ok && !["private_address", "port_not_allowed", "invalid_host"].includes(report.code ?? "") &&
              <Button type="button" variant="secondary" onClick={save} disabled={busy}>Save anyway</Button>}
            <Button type="button" onClick={save} disabled={busy || (f.connectionMode === "direct" && !report?.ok)}>{busy ? "Saving…" : editing ? "Save changes" : "Save camera"}</Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function TestReport({ report }: { report: ProbeReport }) {
  const res = (s: { width: number | null; height: number | null }) => (s.width && s.height ? `${s.width}×${s.height}` : "resolution not reported");
  return (
    <div className="space-y-3">
      <Alert tone={report.ok ? "good" : report.code === "unsupported_codec" ? "warning" : "critical"}>
        {report.ok ? "Connected. The camera is sending video." : report.message}
      </Alert>
      <ul className="space-y-1.5 text-sm">
        {report.steps.map((s) => (
          <li key={s.step} className="flex items-start gap-2">
            {s.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-good" aria-label="Passed" />
              : s.step === "sub_stream" ? <MinusCircle className="mt-0.5 size-4 shrink-0 text-warning" aria-label="Not available" />
              : <CircleX className="mt-0.5 size-4 shrink-0 text-critical" aria-label="Failed" />}
            <span><span className="text-ink-100">{STEP_LABEL[s.step]}</span>
              {!s.ok && s.message && <span className="block text-xs text-ink-300">{s.step === "sub_stream" ? "Not found. The main stream will be used in the grid too." : s.message}</span>}
            </span>
          </li>
        ))}
      </ul>
      {(report.main || report.device?.manufacturer) && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg border border-ink-700 bg-ink-900/50 p-3 text-xs">
          {report.device?.manufacturer && <><dt className="text-ink-400">Device</dt><dd className="text-ink-100">{report.device.manufacturer} {report.device.model}</dd></>}
          {report.main && <><dt className="text-ink-400">Main stream</dt><dd className="text-ink-100">{report.main.codec} · {res(report.main)} · {report.main.latencyMs} ms</dd></>}
          {report.sub && <><dt className="text-ink-400">Sub-stream</dt><dd className="text-ink-100">{report.sub.codec} · {res(report.sub)}</dd></>}
          {report.main?.codecSupport === "limited" && <dd className="col-span-2 text-warning">H.265 plays only in some browsers. Setting the camera to H.264 is recommended.</dd>}
        </dl>
      )}
    </div>
  );
}
