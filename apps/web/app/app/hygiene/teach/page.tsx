"use client";
/** Teach AI: collect photos of people from the kitchen cameras and mark what they wear. */
import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, Trash2, Undo2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, PageHeader, Select, Spinner, cx } from "@/components/ui";

type Mark = "yes" | "no" | "not_visible";
type Item = "cap" | "hairnet" | "mask" | "gloves" | "uniform" | "shoes";
type Cam = { id: string; name: string; branch: string; status: string; chosen: boolean; last_try_at: string | null; last_result: string | null; photos: number };
type Data = {
  settings: { is_active: boolean; start: string; end: string; every_min: number; consent_at: string | null; consent_by: string | null } | null;
  cameras: Cam[]; total: number; todo: number; items: Record<Item, Record<Mark, number>>; firstModel: number; maxPhotos: number; maxTodo: number; keepDays: number; available: boolean;
};
type Marks = Partial<Record<Item, Mark>>;
type Sample = { id: string; taken_at: string; camera: string };
const ITEMS: { key: Item; label: string }[] = [{ key: "cap", label: "Cap" }, { key: "hairnet", label: "Hairnet" }, { key: "uniform", label: "Uniform" }, { key: "shoes", label: "Kitchen shoes" }, { key: "mask", label: "Mask" }, { key: "gloves", label: "Gloves" }];
/** Cap and hairnet are one question: what is on the head? */
const HEAD: { key: string; label: string; marks: Pick<Marks, "cap" | "hairnet"> }[] = [
  { key: "cap", label: "Cap", marks: { cap: "yes", hairnet: "no" } }, { key: "hairnet", label: "Hairnet", marks: { cap: "no", hairnet: "yes" } },
  { key: "none", label: "Nothing", marks: { cap: "no", hairnet: "no" } }, { key: "hidden", label: "Can't see", marks: { cap: "not_visible", hairnet: "not_visible" } },
];
const MARKS: { key: Mark; label: string }[] = [{ key: "yes", label: "Yes" }, { key: "no", label: "No" }, { key: "not_visible", label: "Can't see" }];
const RESULT: Record<string, string> = {
  saved: "Saved a photo last time", nobody: "Nobody in the picture last time", too_small: "People are too far away or too small. Choose a closer camera.",
  no_video: "No video from this camera last time", no_ai: "The AI engine did not answer last time",
};
const when = (d: string) => new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

export default function TeachPage() {
  const { data: d, error, reload } = useApi<Data>("/tenant/training");
  const [wiping, setWiping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") void reload(); }, 60_000);
    return () => clearInterval(t);
  }, [reload]);
  if (!d) return error ? <Alert tone="critical">{error}</Alert> : <Spinner />;
  const wipe = async () => {
    setBusy(true); setErr(null);
    try { await api("/tenant/training", { method: "DELETE" }); await reload(); setWiping(false); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <Link href="/app/hygiene" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-300 hover:text-white"><ArrowLeft className="size-4" /> Kitchen hygiene</Link>
      <PageHeader title="Teach AI: cap, uniform, shoes and more" description="Lensmon collects photos of people from your cameras. You mark what they wear. AI learns from your marks." />
      <div className="space-y-4">
        <Alert tone="warning">AI does not check caps, hairnets, uniforms, shoes, masks or gloves yet, so it cannot highlight them. This page prepares the photos it needs to learn.</Alert>
        {!d.available && <Alert tone="critical">Live video or the AI engine is not set up on this installation, so photos cannot be collected.</Alert>}
        <Collect key={`${d.settings?.consent_at}${d.settings?.is_active}`} d={d} reload={reload} />
        <Marking todo={d.todo} active={!!d.settings?.is_active} reload={reload} />
        <Progress d={d} />
        {d.total > 0 && (
          <Card><div className="flex flex-wrap items-center justify-between gap-3 p-5">
            <p className="text-sm text-ink-300">Photos are deleted after {d.keepDays} days. You can delete them all now; this also stops collecting.</p>
            <Button variant="secondary" onClick={() => { setErr(null); setWiping(true); }}><Trash2 className="size-4" /> Delete all photos</Button>
          </div></Card>
        )}
      </div>
      <Modal open={wiping} title="Delete all training photos?" onClose={() => setWiping(false)}>
        <p className="text-sm text-ink-200">{d.total} photos and all your marks will be deleted. This cannot be undone.</p>
        {err && <div className="mt-3"><Alert tone="critical">{err}</Alert></div>}
        <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={() => setWiping(false)}>Cancel</Button><Button variant="danger" disabled={busy} onClick={() => void wipe()}>Delete all</Button></div>
      </Modal>
    </>
  );
}

function Collect({ d, reload }: { d: Data; reload: () => Promise<unknown> }) {
  const s = d.settings;
  const on = !!s?.is_active;
  const [cams, setCams] = useState<string[]>(d.cameras.filter((c) => c.chosen).map((c) => c.id));
  const [start, setStart] = useState(s?.start ?? "09:00");
  const [end, setEnd] = useState(s?.end ?? "23:00");
  const [every, setEvery] = useState(s?.every_min ?? 10);
  const [told, setTold] = useState(on);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async (isActive: boolean) => {
    setBusy(true); setErr(null); setSaved(false);
    try { await api("/tenant/training/settings", { method: "PUT", body: { isActive, cameraIds: cams, start, end, everyMin: every, staffInformed: told } }); await reload(); setSaved(true); }
    catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHeader title="1. Collect photos" description="Choose cameras that see people closely, such as a prep table or the kitchen door."
        action={<Badge tone={on ? "good" : "neutral"} dot>{on ? "Collecting" : "Off"}</Badge>} />
      <div className="space-y-4 p-5">
        {!d.cameras.length ? <p className="text-sm text-ink-300">Add a camera first.</p> : (
          <fieldset><legend className="mb-2 text-sm font-medium text-ink-100">Cameras</legend>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {d.cameras.map((c) => (
                <li key={c.id}><label className="flex h-full cursor-pointer items-start gap-3 rounded-lg border border-ink-700 p-3 text-sm">
                  <input type="checkbox" className="mt-1" checked={cams.includes(c.id)} onChange={(e) => setCams((x) => (e.target.checked ? [...x, c.id] : x.filter((i) => i !== c.id)))} />
                  <span><span className="text-ink-100">{c.name}</span> <span className="text-xs text-ink-400">{c.branch}</span>
                    <span className="block text-xs text-ink-300">{c.photos} {c.photos === 1 ? "photo" : "photos"}{c.chosen && c.last_result ? `. ${RESULT[c.last_result]}` : ""}</span></span>
                </label></li>
              ))}
            </ul>
          </fieldset>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label="From"><Input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Until"><Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
          <Field label="One picture every"><Select value={every} onChange={(e) => setEvery(Number(e.target.value))}>{[5, 10, 20, 30, 60].map((m) => <option key={m} value={m}>{m} minutes</option>)}</Select></Field>
        </div>
        <label className="flex items-start gap-3 text-sm text-ink-200"><input type="checkbox" className="mt-1" checked={told} onChange={(e) => setTold(e.target.checked)} />
          <span>I have told the staff that photos from these cameras, which can show their faces, will be used to teach Lensmon AI to check caps, hairnets, uniforms, shoes, masks and gloves. CCTV signs are up, and no chosen camera shows a toilet or changing room.</span></label>
        {err && <Alert tone="critical">{err}</Alert>}
        {saved && <Alert tone="good">Saved.</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || !told || !cams.length || !d.available} onClick={() => void save(true)}>{on ? "Save changes" : "Start collecting"}</Button>
          {on && <Button variant="secondary" disabled={busy} onClick={() => void save(false)}>Stop collecting</Button>}
        </div>
        <p className="text-xs text-ink-400">Collecting pauses when {d.maxTodo} photos are waiting for you, and ends at {d.maxPhotos} photos.</p>
      </div>
    </Card>
  );
}

function Marking({ todo, active, reload }: { todo: number; active: boolean; reload: () => Promise<unknown> }) {
  const [queue, setQueue] = useState<Sample[] | null>(null);
  const [last, setLast] = useState<{ s: Sample; m: Marks } | null>(null);
  const [m, setM] = useState<Marks>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = async () => {
    setBusy(true); setErr(null);
    try { setQueue((await api<{ samples: Sample[] }>("/tenant/training/samples")).samples); setM({}); await reload(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  const cur = queue?.[0];
  const next = async (call: () => Promise<unknown>, undo: typeof last) => {
    setBusy(true); setErr(null);
    try {
      await call();
      setLast(undo); setM({});
      const rest = queue!.slice(1);
      if (rest.length) setQueue(rest); else await load();
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  const ready = ITEMS.every((i) => m[i.key]);
  return (
    <Card>
      <CardHeader title="2. Mark photos" description={`${todo} waiting. If you are not sure, choose "Can't see". Never guess.`} />
      <div className="p-5">
        {err && <div className="mb-4"><Alert tone="critical">{err}</Alert></div>}
        {!cur ? (todo > 0 ? <Button disabled={busy} onClick={() => void load()}>Start marking</Button>
          : <EmptyState title="No photos to mark">{active ? "Photos appear here when people are close to the chosen cameras. Come back later." : "Start collecting first."}</EmptyState>) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,20rem)_1fr]">
            <figure>
              <img key={cur.id} src={`/api/tenant/training/samples/${cur.id}/image`} alt="Person to mark" className="mx-auto max-h-[26rem] w-full rounded-lg bg-black object-contain" />
              <figcaption className="mt-2 text-xs text-ink-400">{cur.camera}, {when(cur.taken_at)}</figcaption>
            </figure>
            <div className="space-y-4">
              <div role="group" aria-label="On the head">
                <div className="mb-1.5 text-sm font-medium text-ink-100">On the head</div>
                <div className="grid max-w-md grid-cols-2 gap-2 sm:grid-cols-4">
                  {HEAD.map((h) => { const on = m.cap === h.marks.cap && m.hairnet === h.marks.hairnet; return <button key={h.key} type="button" aria-pressed={on} onClick={() => setM((x) => ({ ...x, ...h.marks }))}
                    className={cx("min-h-11 rounded-lg border px-2 text-sm", on ? "border-accent-500 bg-accent-600 font-medium text-white" : "border-ink-700 text-ink-200 hover:border-ink-500")}>{h.label}</button>; })}
                </div>
              </div>
              {ITEMS.filter((i) => i.key !== "cap" && i.key !== "hairnet").map((i) => (
                <div key={i.key} role="group" aria-label={i.label}>
                  <div className="mb-1.5 text-sm font-medium text-ink-100">{i.label}</div>
                  <div className="grid max-w-md grid-cols-3 gap-2">
                    {MARKS.map((k) => <button key={k.key} type="button" aria-pressed={m[i.key] === k.key} onClick={() => setM((x) => ({ ...x, [i.key]: k.key }))}
                      className={cx("min-h-11 rounded-lg border px-2 text-sm", m[i.key] === k.key ? "border-accent-500 bg-accent-600 font-medium text-white" : "border-ink-700 text-ink-200 hover:border-ink-500")}>{k.label}</button>)}
                  </div>
                </div>
              ))}
              <p className="text-xs text-ink-400">Uniform: your full kitchen uniform; an apron over home clothes is &ldquo;No&rdquo;. Kitchen shoes: closed shoes are &ldquo;Yes&rdquo;; slippers, sandals and bare feet are &ldquo;No&rdquo;. Mask: under the chin is &ldquo;No&rdquo;. Gloves: one bare hand is &ldquo;No&rdquo;.</p>
              <div className="flex flex-wrap gap-2">
                <Button disabled={!ready || busy} onClick={() => void next(() => api(`/tenant/training/samples/${cur.id}/label`, { method: "POST", body: m }), { s: cur, m })}>Save and next</Button>
                <Button variant="secondary" disabled={busy} onClick={() => void next(() => api(`/tenant/training/samples/${cur.id}`, { method: "DELETE" }), null)}><Trash2 className="size-4" /> Delete photo</Button>
                {last && <Button variant="ghost" disabled={busy} onClick={() => { setQueue([last.s, ...queue!.filter((x) => x.id !== last.s.id)]); setM(last.m); setLast(null); }}><Undo2 className="size-4" /> Back</Button>}
              </div>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

function Progress({ d }: { d: Data }) {
  return (
    <Card>
      <CardHeader title="3. Progress" description={`A first test model needs about ${d.firstModel} photos with each item and ${d.firstModel} without.`} />
      <div className="grid grid-cols-1 gap-4 p-5 md:grid-cols-3">
        {ITEMS.map((i) => (
          <div key={i.key}>
            <div className="mb-2 text-sm font-medium text-ink-100">{i.label}</div>
            {(["yes", "no"] as const).map((k) => {
              const n = d.items[i.key][k];
              return (
                <div key={k} className="mb-3">
                  <div className="mb-1 flex justify-between text-xs text-ink-300"><span>{k === "yes" ? "With" : "Without"}</span><span>{n} of {d.firstModel}</span></div>
                  <progress className="block h-2 w-full appearance-none overflow-hidden rounded-full bg-ink-700 [&::-moz-progress-bar]:bg-accent-500 [&::-webkit-progress-bar]:bg-ink-700 [&::-webkit-progress-value]:bg-accent-500" value={Math.min(n, d.firstModel)} max={d.firstModel} aria-label={`${i.label}, ${k === "yes" ? "with" : "without"}`} />
                </div>
              );
            })}
          </div>
        ))}
        <p className="text-xs text-ink-400 md:col-span-3">After that we train and test a first model. Alerts are switched on only if the test shows it is accurate enough. More photos make it better. If your staff always wear an item, there are no photos without it to learn from: ask someone who agrees to stand in front of the camera without it for a short time, when no food is being made.</p>
      </div>
    </Card>
  );
}
