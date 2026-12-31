"use client";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button, Input, Modal, Spinner } from "@/components/ui";

type Cam = { id: string; name: string; branch_name: string; location: string | null };

/** Chooses single cameras a viewer may see, on top of whole locations. Admins always see every camera. */
export function CameraAccessModal({ user, locations, onClose }: { user: { id: string; full_name: string }; locations: string[]; onClose: () => void }) {
  const [cams, setCams] = useState<Cam[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const [list, grants] = await Promise.all([
          api<{ cameras: Cam[] }>("/tenant/cameras"),
          api<{ cameraIds: string[] }>(`/tenant/users/${user.id}/camera-grants`),
        ]);
        setCams(list.cameras);
        setSelected(new Set(grants.cameraIds));
      } catch (e) { setError(errorMessage(e)); }
    })();
  }, [user.id]);

  const shown = (cams ?? []).filter((c) => `${c.name} ${c.branch_name} ${c.location ?? ""}`.toLowerCase().includes(filter.toLowerCase()));
  const byBranch = shown.reduce<Record<string, Cam[]>>((a, c) => ((a[c.branch_name] ??= []).push(c), a), {});
  const toggle = (ids: string[], on: boolean) => setSelected((s) => { const n = new Set(s); ids.forEach((id) => (on ? n.add(id) : n.delete(id))); return n; });

  async function save() {
    setBusy(true); setError(null);
    try { await api(`/tenant/users/${user.id}/camera-grants`, { method: "PUT", body: { cameraIds: [...selected] } }); onClose(); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <Modal open title={`Camera access: ${user.full_name}`} onClose={onClose}>
      <div className="space-y-4">
        {error && <Alert tone="critical">{error}</Alert>}
        <p className="text-sm text-ink-300">{locations.length ? `This person already has every camera at ${locations.join(", ")}. Tick single cameras to add more.` : "This person can watch only the cameras ticked here, and sees only their alerts and health."}</p>
        {!cams ? <Spinner /> : cams.length === 0 ? <p className="text-sm text-ink-400">There are no cameras yet.</p> : <>
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter cameras" aria-label="Filter cameras" />
          <div className="max-h-80 space-y-4 overflow-y-auto pr-1">
            {Object.entries(byBranch).map(([branch, list]) => {
              const all = list.every((c) => selected.has(c.id));
              return (
                <fieldset key={branch}>
                  <legend className="mb-1.5 flex w-full items-center justify-between text-xs font-medium text-ink-300">
                    <span>{branch}</span>
                    <button type="button" className="text-accent-300 hover:underline" onClick={() => toggle(list.map((c) => c.id), !all)}>{all ? "Clear branch" : "Select branch"}</button>
                  </legend>
                  {list.map((c) => (
                    <label key={c.id} className="flex items-center gap-2 rounded px-1 py-1 text-sm text-ink-100 hover:bg-ink-750">
                      <input type="checkbox" checked={selected.has(c.id)} onChange={(e) => toggle([c.id], e.target.checked)} />
                      {c.name}{c.location && <span className="text-xs text-ink-400">· {c.location}</span>}
                    </label>
                  ))}
                </fieldset>
              );
            })}
          </div>
          <p className="text-xs text-ink-400">{selected.size} of {cams.length} cameras selected</p>
        </>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={busy || !cams}>{busy ? "Saving…" : "Save access"}</Button></div>
      </div>
    </Modal>
  );
}
