"use client";
/** Changes the saved login of every camera on one recorder together. The password is sent once per camera and never shown again. */
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { Alert, Button, Field, Input, Modal, Select, Spinner } from "@/components/ui";
import type { Camera } from "./types";

const keyOf = (c: Camera) => `${c.edge_device_id ?? "direct"}|${c.host}|${c.rtsp_port ?? 554}`;

export function RecorderPassword({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  // All cameras, whatever the page behind is filtered to: a camera left out would keep trying the old password.
  const list = useApi<{ cameras: Camera[] }>("/tenant/cameras?status=all");
  const groups = new Map<string, Camera[]>();
  for (const c of list.data?.cameras ?? []) if (c.host) groups.set(keyOf(c), [...(groups.get(keyOf(c)) ?? []), c]);
  const options = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  const [picked, setPicked] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState<{ name: string; why: string }[]>([]);
  const [done, setDone] = useState(0);
  const key = picked || options[0]?.[0] || "";
  const cams = groups.get(key) ?? [];
  const busy = progress !== null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const bad: typeof failed = [];
    setFailed([]); setDone(0);
    for (const [i, c] of cams.entries()) {
      setProgress(i);
      try {
        await api(`/tenant/cameras/${c.id}`, { method: "PATCH", body: {
          ...(username.trim() ? { username: username.trim() } : {}), password,
          // Sent back unchanged so that saving a password can never reset them.
          aiEnabled: c.ai_enabled, tags: c.tags, rtspPort: c.rtsp_port ?? 554, rtspTransport: c.rtsp_transport ?? "tcp",
        } });
      } catch (err) { bad.push({ name: c.name, why: errorMessage(err) }); }
    }
    setProgress(null); setFailed(bad); setDone(cams.length - bad.length);
    if (!bad.length) { setPassword(""); setAgain(""); }
  }

  return (
    <Modal open title="Change recorder password" onClose={busy ? () => {} : done && !failed.length ? onSaved : onClose}>
      {list.error ? <Alert tone="critical">{list.error}</Alert> : !list.data ? <Spinner /> : !options.length ? <p className="text-sm text-ink-300">No cameras with an address yet.</p>
        : done > 0 && !failed.length ? (
          <div className="space-y-4 text-sm">
            <Alert tone="good">New login saved for {done} camera{done === 1 ? "" : "s"}.</Alert>
            <p className="text-ink-200"><b className="text-strong">Now change the password on the recorder</b>, to exactly the same one. The cameras come back by themselves, usually within 10 minutes. &ldquo;Login failed&rdquo; until then is normal.</p>
            <div className="flex justify-end"><Button onClick={onSaved}>Done</Button></div>
          </div>
        ) : (
          <form className="space-y-4 text-sm" onSubmit={save}>
            <p className="text-ink-300">Save the new password <b className="text-ink-100">here first</b>, then change it on the recorder. In this order Lensmon does not keep trying the old password, which could lock the recorder&apos;s user.</p>
            {failed.length > 0 && <Alert tone="critical">{done} saved, {failed.length} not saved: {failed.map((f) => `${f.name} (${f.why})`).join("; ")}. Press the button again to retry.</Alert>}
            {options.length > 1 && (
              <Field label="Recorder"><Select value={key} onChange={(e) => setPicked(e.target.value)} disabled={busy}>
                {options.map(([k, cs]) => <option key={k} value={k}>{cs[0]!.host} · {cs.length} camera{cs.length === 1 ? "" : "s"}{cs[0]!.edge_device_name ? ` · ${cs[0]!.edge_device_name}` : ""}</option>)}
              </Select></Field>
            )}
            {options.length === 1 && <p className="text-ink-200">Recorder <b className="text-strong">{cams[0]!.host}</b> · {cams.length} camera{cams.length === 1 ? "" : "s"}</p>}
            <Field label="Username" hint="Leave blank to keep the saved username."><Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" spellCheck={false} maxLength={128} disabled={busy} /></Field>
            <Field label="New password" hint="Stored encrypted. Never shown again."><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required maxLength={256} disabled={busy} /></Field>
            <Field label="New password again" error={again && again !== password ? "The two passwords are different." : undefined}><Input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required maxLength={256} disabled={busy} /></Field>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {busy && <span role="status" className="mr-auto text-xs text-ink-300">Saving {progress! + 1} of {cams.length}. Keep this window open.</span>}
              <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button type="submit" disabled={busy || !password || password !== again}>Save for {cams.length} camera{cams.length === 1 ? "" : "s"}</Button>
            </div>
          </form>
        )}
    </Modal>
  );
}
