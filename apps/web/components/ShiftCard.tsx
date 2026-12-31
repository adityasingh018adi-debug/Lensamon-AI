"use client";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button, Card, CardHeader, Input } from "@/components/ui";

export type Shift = { name: string; start: string };

/** Company-wide shifts, used to group the compliance score. A shift runs until the next one starts. */
export function ShiftCard({ shifts, reload }: { shifts: Shift[]; reload: () => Promise<unknown> }) {
  const [rows, setRows] = useState(shifts);
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (i: number, x: Partial<Shift>) => { setMsg(null); setRows(rows.map((r, j) => (j === i ? { ...r, ...x } : r))); };
  return (
    <Card id="shifts">
      <CardHeader title="Shifts" description="Used to show the compliance score by shift. Each shift runs until the next one starts. Past scores are grouped again when you change this." />
      <form className="space-y-3 p-5" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setMsg(null);
        try { const r = await api<{ shifts: Shift[] }>("/tenant/hygiene/shifts", { method: "PUT", body: { shifts: rows } }); setRows(r.shifts); await reload(); setMsg({ tone: "good", text: "Shifts saved." }); }
        catch (x) { setMsg({ tone: "critical", text: errorMessage(x) }); } finally { setBusy(false); }
      }}>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-3">
            <Input aria-label={`Name of shift ${i + 1}`} className="max-w-xs" required maxLength={30} value={r.name} onChange={(e) => set(i, { name: e.target.value })} />
            <span className="shrink-0 text-sm text-ink-300">starts</span>
            <Input aria-label={`Start of shift ${i + 1}`} className="!w-32" type="time" required value={r.start} onChange={(e) => set(i, { start: e.target.value })} />
            {rows.length > 1 && <Button type="button" variant="ghost" aria-label={`Remove shift ${r.name}`} onClick={() => { setMsg(null); setRows(rows.filter((_, j) => j !== i)); }}><Trash2 className="size-4" /></Button>}
          </div>))}
        <div className="flex flex-wrap gap-2 pt-1"><Button disabled={busy}>{busy ? "Saving…" : "Save shifts"}</Button>
          {rows.length < 4 && <Button type="button" variant="secondary" onClick={() => { setMsg(null); setRows([...rows, { name: "", start: "" }]); }}><Plus className="size-4" /> Add shift</Button>}</div>
      </form>
    </Card>
  );
}
