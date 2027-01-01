"use client";
/**
 * Import many channels of one NVR / DVR at once (Dahua, CP Plus, Hikvision, Uniview).
 * One address and login for the recorder; the user picks which channels to add.
 * Direct: the cloud tests every channel and adds the working ones. Edge: the site's Edge device
 * tests them after saving. The recorder password is sent once and never shown again.
 */
import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, CircleX, Globe, MinusCircle, Router } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button, Field, Input, Modal, Select, cx } from "@/components/ui";
import type { Meta } from "./types";

type Result = {
  added: { id: string; name: string; channel: number }[];
  failed: { channel: number; name: string; code: string | null; message: string | null }[];
  skipped: { channel: number; name: string; reason: string }[];
  testedOnDevice: boolean;
};

const BRANDS = [
  ["dahua", "Dahua / CP Plus / Imou (SmartPSS, gDMSS)"],
  ["hikvision", "Hikvision / Hilook (iVMS, Hik-Connect)"],
  ["uniview", "Uniview (EZStation, EZView)"],
] as const;

export function NvrImport({ meta, onClose, onSaved }: { meta: Meta; onClose: () => void; onSaved: () => void }) {
  const [step, setStep] = useState(0);
  const [branchId, setBranchId] = useState(meta.branches[0]?.id ?? "");
  const [mode, setMode] = useState<"edge" | "direct">(meta.edgeDevices.length ? "edge" : "direct");
  const [edgeDeviceId, setEdgeDeviceId] = useState("");
  const [brand, setBrand] = useState<(typeof BRANDS)[number][0]>("dahua");
  const [host, setHost] = useState("");
  const [rtspPort, setRtspPort] = useState("554");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [count, setCount] = useState("16");
  const [picked, setPicked] = useState<Set<number>>(() => new Set(Array.from({ length: 16 }, (_, i) => i + 1)));
  const [names, setNames] = useState<Record<number, string>>({});
  const [ai, setAi] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const devices = meta.edgeDevices.filter((d) => d.branch_id === branchId);
  const n = Math.min(64, Math.max(1, Number(count) || 1));
  const channels = Array.from({ length: n }, (_, i) => i + 1);
  const free = Math.max(0, meta.usage.limit - meta.usage.used);
  const chosen = channels.filter((c) => picked.has(c));
  const overLimit = chosen.length > free;

  function setChannelCount(v: string) {
    setCount(v);
    const k = Math.min(64, Math.max(1, Number(v) || 1));
    setPicked(new Set(Array.from({ length: k }, (_, i) => i + 1)));
  }
  const toggle = (c: number) => setPicked((p) => { const s = new Set(p); if (s.has(c)) s.delete(c); else s.add(c); return s; });

  const step0Valid = branchId && (mode === "direct" || edgeDeviceId);
  const step1Valid = host.trim() && /^[a-zA-Z0-9.\-:]+$/.test(host.trim());

  async function run() {
    setBusy(true); setError(null);
    try {
      const r = await api<Result>("/tenant/cameras/nvr-import", { method: "POST", body: {
        branchId, connectionMode: mode, edgeDeviceId: mode === "edge" ? edgeDeviceId : null, host: host.trim(),
        rtspPort: Number(rtspPort) || 554, vendorTemplate: brand, username, password, aiEnabled: ai,
        channels: chosen.map((c) => ({ channel: c, ...(names[c]?.trim() ? { name: names[c].trim() } : {}) })),
      } });
      setResult(r); setStep(3);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  const steps = ["Location", "Recorder", "Channels", "Result"];
  return (
    <Modal open title="Import cameras from an NVR / DVR" onClose={result?.added.length ? onSaved : onClose} width="max-w-2xl">
      <ol className="mb-5 flex flex-wrap items-center gap-2 text-xs" aria-label="Steps">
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
          <p className="text-sm text-ink-300">For a recorder that shows many cameras as channels, like SmartPSS or iVMS. Every channel you pick becomes a camera in Lensmon, using the recorder&apos;s address and login.</p>
          <Field label="Branch">
            <Select value={branchId} onChange={(e) => { setBranchId(e.target.value); setEdgeDeviceId(""); }}>
              {meta.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <fieldset>
            <legend className="mb-2 text-xs font-medium text-ink-200">How can Lensmon AI reach the recorder?</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {([
                ["edge", Router, "Through a Lensmon Edge device", "Recommended. The recorder stays on the site network. No port forwarding."],
                ["direct", Globe, "Directly over the internet", "Only if the recorder has a public address or port forwarding. Private addresses are refused."],
              ] as const).map(([m, Icon, title, desc]) => (
                <label key={m} className={cx("cursor-pointer rounded-lg border p-3 text-sm", mode === m ? "border-accent-500 bg-accent-500/8" : "border-ink-600 hover:border-ink-400")}>
                  <input type="radio" name="nvr-mode" className="sr-only" checked={mode === m} onChange={() => setMode(m)} />
                  <span className="flex items-center gap-2 font-medium text-strong"><Icon className="size-4 text-accent-400" aria-hidden />{title}</span>
                  <span className="mt-1 block text-xs leading-relaxed text-ink-300">{desc}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {mode === "edge" && (devices.length ? (
            <Field label="Edge device at this branch">
              <Select value={edgeDeviceId} onChange={(e) => setEdgeDeviceId(e.target.value)}>
                <option value="">Choose…</option>
                {devices.map((d) => <option key={d.id} value={d.id}>{d.name}{d.status === "pending" ? " (not enrolled yet)" : ""}</option>)}
              </Select>
            </Field>
          ) : (
            <Alert tone="warning">This branch has no Edge device yet. <Link href="/app/cameras/edge" className="underline">Set one up</Link> on a computer at the site (the one running SmartPSS works), or connect directly.</Alert>
          ))}
        </div>
      )}

      {step === 1 && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Recorder brand">
              <Select value={brand} onChange={(e) => setBrand(e.target.value as typeof brand)}>
                {BRANDS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </Select>
            </Field>
            <Field label={mode === "edge" ? "Recorder IP on the site network" : "Public IP or host name"}
              hint={brand === "dahua" ? "In SmartPSS: Devices, the recorder's IP column." : brand === "hikvision" ? "In iVMS: Device Management, the IP column." : undefined}>
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder={mode === "edge" ? "192.168.1.108" : "nvr.example.com"} spellCheck={false} autoFocus />
            </Field>
            <Field label="RTSP port" hint="Usually 554."><Input type="number" value={rtspPort} onChange={(e) => setRtspPort(e.target.value)} /></Field>
            <Field label="Number of channels on the recorder" hint="Usually 4, 8, 16, 32 or 64."><Input type="number" min={1} max={64} value={count} onChange={(e) => setChannelCount(e.target.value)} /></Field>
            <Field label="Recorder username"><Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" spellCheck={false} /></Field>
            <Field label="Recorder password" hint="Stored encrypted. Never shown again. A separate view-only user on the recorder is safest.">
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </Field>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="text-ink-200">{chosen.length} of {n} channels selected · {free} free on your plan</span>
            <span className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => setPicked(new Set(channels))}>Select all</Button>
              <Button type="button" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
            </span>
          </div>
          {mode === "edge" && chosen.length > 0 && (
            <p className="text-xs text-ink-300">
              Estimated constant upload from the site: <b className="text-ink-100">{(chosen.length * 0.3).toFixed(1)}–{chosen.length} Mbps</b> (about 0.3–1 Mbps per
              camera&apos;s sub-stream). If the line&apos;s upload speed is lower, add fewer cameras first or lower the sub-stream bitrate on the recorder.
            </p>
          )}
          {overLimit && <Alert tone="warning">Your plan has room for {free} more camera{free === 1 ? "" : "s"}. Select fewer channels or upgrade the plan.</Alert>}
          <ul className="grid grid-cols-1 max-h-80 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
            {channels.map((c) => (
              <li key={c} className={cx("flex items-center gap-2 rounded-lg border p-2", picked.has(c) ? "border-accent-500/60" : "border-ink-700")}>
                <input type="checkbox" checked={picked.has(c)} onChange={() => toggle(c)} aria-label={`Add channel ${c}`} className="size-4 accent-accent-500" />
                <span className="w-10 shrink-0 whitespace-nowrap text-xs text-ink-400">Ch {c}</span>
                <Input value={names[c] ?? ""} onChange={(e) => setNames((p) => ({ ...p, [c]: e.target.value }))} placeholder={`Channel ${c}`}
                  aria-label={`Name for channel ${c}`} maxLength={120} disabled={!picked.has(c)} />
              </li>
            ))}
          </ul>
          <label className="flex items-center gap-2 text-sm text-ink-200">
            <input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} className="size-4 accent-accent-500" />
            Turn on AI for these cameras now (you can draw zones and rules later)
          </label>
          <p className="text-xs text-ink-400">
            {mode === "direct" ? "Each channel is tested before it is added; channels with no camera or a wrong login are listed and not added."
              : "The Edge device checks each channel on the site network after saving. Status appears within about a minute."}
            {" "}Channels already in Lensmon are skipped.
          </p>
        </div>
      )}

      {step === 3 && result && (
        <div className="space-y-4">
          <Alert tone={result.added.length ? "good" : "critical"}>
            {result.added.length
              ? `${result.added.length} camera${result.added.length === 1 ? "" : "s"} added${result.testedOnDevice ? ". The Edge device is checking them now." : "."}`
              : "No cameras were added."}
          </Alert>
          <ul className="max-h-80 space-y-1.5 overflow-y-auto text-sm">
            {result.added.map((x) => <li key={`a${x.channel}`} className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-good" aria-label="Added" /><span>Ch {x.channel} · {x.name}</span></li>)}
            {result.failed.map((x) => (
              <li key={`f${x.channel}`} className="flex items-start gap-2"><CircleX className="mt-0.5 size-4 shrink-0 text-critical" aria-label="Not added" />
                <span>Ch {x.channel} · {x.name}<span className="block text-xs text-ink-300">{x.message ?? "Could not connect."}</span></span></li>
            ))}
            {result.skipped.map((x) => <li key={`s${x.channel}`} className="flex items-start gap-2"><MinusCircle className="mt-0.5 size-4 shrink-0 text-ink-400" aria-label="Skipped" /><span>Ch {x.channel} · already in Lensmon</span></li>)}
          </ul>
          {result.failed.some((x) => x.code === "auth_failed") && <p className="text-xs text-ink-300">The recorder rejected the login. Check the username and password, then import again: channels already added are skipped.</p>}
        </div>
      )}

      <div className="mt-4 flex justify-between border-t border-ink-700 pt-4">
        {step < 3 ? (
          <Button type="button" variant="ghost" onClick={step === 0 ? onClose : () => setStep(step - 1)} disabled={busy}>{step === 0 ? "Cancel" : "Back"}</Button>
        ) : <Button type="button" variant="ghost" onClick={() => { setResult(null); setStep(1); }}>Import more</Button>}
        {step < 2 && <Button type="button" disabled={step === 0 ? !step0Valid : !step1Valid} onClick={() => { setError(null); setStep(step + 1); }}>Continue</Button>}
        {step === 2 && <Button type="button" onClick={run} disabled={busy || !chosen.length || overLimit}>
          {busy ? (mode === "direct" ? "Testing channels…" : "Adding…") : `Add ${chosen.length} camera${chosen.length === 1 ? "" : "s"}`}</Button>}
        {step === 3 && <Button type="button" onClick={result?.added.length ? onSaved : onClose}>Done</Button>}
      </div>
    </Modal>
  );
}
