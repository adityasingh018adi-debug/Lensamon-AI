"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { Alert, Button, Card, Input, PageHeader, Select, Spinner } from "@/components/ui";

type Rule = { text: string; cameraIds: string[] | null };
type Data = { rules: Rule[]; defaults: Rule[]; cameras: { id: string; name: string; branch: string }[] };

export default function StandardRulesPage() {
  const { data, error } = useApi<Data>("/tenant/camera-round/standards");
  const [rules, setRules] = useState<(Rule & { key: number })[] | null>(null);
  const [next, setNext] = useState(1000);
  const [state, setState] = useState<"saved" | "changed" | "busy" | "done">("saved");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (data) setRules(data.rules.map((r, key) => ({ ...r, key }))); }, [data]);
  useEffect(() => {
    if (state !== "changed") return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [state]);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data || !rules) return <Spinner />;
  const change = (r: typeof rules) => { setRules(r); setState("changed"); setErr(null); };
  const set = (key: number, v: Partial<Rule>) => change(rules.map((r) => (r.key === key ? { ...r, ...v } : r)));
  const save = async () => {
    setState("busy"); setErr(null);
    try { await api("/tenant/camera-round/standards", { method: "PUT", body: { rules: rules.map(({ text, cameraIds }) => ({ text, cameraIds })) } }); setState("done"); }
    catch (e) { setErr(errorMessage(e)); setState("changed"); }
  };
  return (
    <>
      <Link href="/app/cameras" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Cameras</Link>
      <PageHeader title="Standard rules" description="What must be right on your cameras. The list shows next to each camera, for the person who checks it." />
      <div className="mb-4"><Alert>People check these rules. Adding a rule here does not make AI watch it. For what AI can watch, open <Link href="/app/ai" className="underline">AI detection</Link>.</Alert></div>
      <Card>
        <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <ul className="divide-y divide-ink-700/60">
            {rules.map((r) => (
              <li key={r.key} className="px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <Input className="min-w-0 flex-1 basis-60" required minLength={2} maxLength={120} aria-label="Rule" value={r.text} autoFocus={r.key >= 1000 && !r.text} onChange={(e) => set(r.key, { text: e.target.value })} />
                  <Select className="!w-40" aria-label={`Cameras for: ${r.text}`} value={r.cameraIds ? "some" : "all"} onChange={(e) => set(r.key, { cameraIds: e.target.value === "all" ? null : [] })}>
                    <option value="all">All cameras</option><option value="some">{r.cameraIds ? `${r.cameraIds.length} chosen` : "Choose cameras"}</option></Select>
                  <Button type="button" variant="ghost" aria-label={`Remove: ${r.text}`} onClick={() => change(rules.filter((x) => x.key !== r.key))}><Trash2 className="size-4" /></Button>
                </div>
                {r.cameraIds && <fieldset className="mt-3"><legend className="sr-only">Cameras for: {r.text}</legend>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3 lg:grid-cols-4">{data.cameras.map((c) => (
                    <label key={c.id} className="flex min-h-9 items-center gap-2 text-sm text-ink-200"><input type="checkbox" checked={r.cameraIds!.includes(c.id)} onChange={(e) => set(r.key, { cameraIds: e.target.checked ? [...r.cameraIds!, c.id] : r.cameraIds!.filter((x) => x !== c.id) })} />
                      <span className="min-w-0 truncate" title={`${c.name}, ${c.branch}`}>{c.name}</span></label>))}</div>
                  {!r.cameraIds.length && <p className="mt-1 text-xs text-warning">Choose at least one camera, or this rule shows nowhere.</p>}</fieldset>}
              </li>
            ))}
          </ul>
          {!rules.length && <p className="px-5 py-6 text-sm text-ink-300">No rules. Add one, or put back the standard list.</p>}
          <div className="space-y-3 border-t border-ink-700 p-4 sm:px-5">
            {err && <Alert tone="critical">{err}</Alert>}
            {state === "done" && <Alert tone="good">Saved. The cameras show the new list.</Alert>}
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" disabled={rules.length >= 40} onClick={() => { change([...rules, { key: next, text: "", cameraIds: null }]); setNext(next + 1); }}><Plus className="size-4" /> Add rule</Button>
              <Button type="button" variant="ghost" onClick={() => { change(data.defaults.map((r, i) => ({ ...r, key: next + i }))); setNext(next + data.defaults.length); }}>Put back the standard list</Button>
              <Button className="ml-auto" disabled={state !== "changed"}>{state === "busy" ? "Saving…" : "Save"}</Button>
            </div>
          </div>
        </form>
      </Card>
    </>
  );
}
