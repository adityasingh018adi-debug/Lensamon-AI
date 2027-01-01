"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { CircleAlert, CircleCheck, ImageOff, ScanEye, Siren } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button, Card, CardHeader, Input, Spinner, cx } from "@/components/ui";
import { ZoneOverlay, type Point } from "@/components/ai";

type Cam = { id: string; name: string; branch_name: string; ai_enabled: boolean; active_rules: number };
type Result = {
  checkedAt: string; photo: string | null; seen: string | null;
  detections: { label: string; confidence: number; box: [number, number, number, number] }[];
  zones: { name: string; polygon: Point[] }[];
  result: { state: "alert" | "ok" | "problem"; code: string; title: string; reason: string };
};

/** What was last saved with "Start AI on all cameras". */
export type Starter = { hours: { start: string; end: string } | null; email: boolean } | null;

/** One press: AI on, with starter rules, for every camera. */
export function StartAll({ cameras, types, saved, email, onDone }: { cameras: Cam[]; types: string[]; saved: Starter; email: boolean; onDone: () => Promise<unknown> }) {
  const ready = cameras.filter((c) => c.ai_enabled && c.active_rules > 0).length;
  const [always, setAlways] = useState(!!saved && !saved.hours);
  const [start, setStart] = useState(saved?.hours?.start ?? "23:30");
  const [end, setEnd] = useState(saved?.hours?.end ?? "08:30");
  const [mail, setMail] = useState(!!saved?.email && email);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const person = types.includes("person");

  const go = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ cameras: number; rulesKept: number }>("/tenant/ai/start-all", { method: "POST", body: { hours: always ? null : { start, end }, email: mail } });
      setMsg({ tone: "good", text: `AI is on for ${r.cameras} camera${r.cameras === 1 ? "" : "s"}. It starts within about a minute.${r.rulesKept ? " Rules you made yourself were not changed." : ""}` });
      await onDone();
    } catch (e) { setMsg({ tone: "critical", text: errorMessage(e) }); } finally { setBusy(false); }
  };

  return (
    <Card className="mb-4">
      <CardHeader title={ready === cameras.length ? "AI is set up on every camera" : `AI is set up on ${ready} of ${cameras.length} cameras`}
        description="A camera needs AI turned on and at least one alert rule. This button does both for all cameras." />
      <div className="space-y-4 p-5">
        {person && (
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-ink-100">When should a person raise an alert?</legend>
            <div className="space-y-2 text-sm text-ink-200">
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2"><input type="radio" name="when" checked={!always} onChange={() => setAlways(false)} /> Only when closed, from</label>
                <Input type="time" className="!w-32" aria-label="Closed from" value={start} disabled={always} onChange={(e) => setStart(e.target.value)} />
                <span>to</span>
                <Input type="time" className="!w-32" aria-label="Closed until" value={end} disabled={always} onChange={(e) => setEnd(e.target.value)} />
              </div>
              <label className="flex items-center gap-2"><input type="radio" name="when" checked={always} onChange={() => setAlways(true)} /> Any time (good for testing, but gives many alerts in a busy kitchen)</label>
            </div>
          </fieldset>
        )}
        {types.includes("tamper") && <p className="text-xs text-ink-300">You also get an alert at any time if a camera is covered, moved or out of focus.</p>}
        {email && <label className="flex items-center gap-2 text-sm text-ink-200"><input type="checkbox" checked={mail} onChange={(e) => setMail(e.target.checked)} /> Send these alerts by email too</label>}
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button disabled={busy || (!always && (!start || !end))} onClick={go}>{busy ? "Starting…" : ready === cameras.length ? "Save for all cameras" : "Start AI on all cameras"}</Button>
      </div>
    </Card>
  );
}

const LOOK = {
  alert: { icon: Siren, tone: "text-warning" }, ok: { icon: CircleCheck, tone: "text-good" }, problem: { icon: CircleAlert, tone: "text-critical" },
};

/** A live photo from every camera with what AI sees and the reason. */
export function AiCheck({ cameras, onDone }: { cameras: Cam[]; onDone: () => Promise<unknown> }) {
  const [results, setResults] = useState<Record<string, Result | { error: string } | "waiting">>({});
  const [running, setRunning] = useState(false);
  const lock = useRef(false);

  const check = async (list: Cam[]) => {
    if (lock.current) return;
    lock.current = true; setRunning(true);
    setResults((r) => ({ ...r, ...Object.fromEntries(list.map((c) => [c.id, "waiting" as const])) }));
    const todo = [...list];
    // Two at a time, so live video and the AI engine are not slowed down.
    await Promise.all([0, 1].map(async () => {
      for (let c = todo.shift(); c; c = todo.shift()) {
        const id = c.id;
        const res = await api<Result>(`/tenant/cameras/${id}/ai/check`, { method: "POST" }).catch((e) => ({ error: errorMessage(e) }));
        setResults((r) => ({ ...r, [id]: res }));
      }
    }));
    lock.current = false; setRunning(false);
    await onDone();
  };

  const done = cameras.map((c) => results[c.id]).filter((r): r is Result => !!r && r !== "waiting" && "result" in r);
  const shown = cameras.filter((c) => results[c.id]);
  const n = (s: string) => done.filter((r) => r.result.state === s).length;
  return (
    <Card className="mb-4">
      <CardHeader title="AI check" description="Takes one live photo from each camera and shows what AI sees, with the reason. Photos here are not saved."
        action={<Button className="shrink-0 whitespace-nowrap" disabled={running} onClick={() => check(cameras)}><ScanEye className="size-4" /> {running ? `Checking ${done.length} of ${shown.length}` : "Check all cameras"}</Button>} />
      <div className="px-5 py-4">
        <p className="text-xs text-ink-300">AI sees people, vehicles and camera problems. This photo check does not judge caps, hairnets, uniforms, shoes, masks, gloves or hand-washing. Use the photos in <Link href="/app/hygiene" className="underline">Kitchen hygiene</Link> for that.</p>
        {done.length > 0 && <p className="mt-3 text-sm text-ink-100" role="status">{n("ok") + n("alert")} working, {n("problem")} need attention{n("alert") ? `, ${n("alert")} match an alert rule now` : ""}.</p>}
        {shown.length > 0 && (
          <ul className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {shown.map((c) => <CheckCard key={c.id} cam={c} res={results[c.id]!} busy={running} again={() => check([c])} />)}
          </ul>
        )}
      </div>
    </Card>
  );
}

function CheckCard({ cam, res, busy, again }: { cam: Cam; res: Result | { error: string } | "waiting"; busy: boolean; again: () => void }) {
  const r = res !== "waiting" && "result" in res ? res : null;
  const look = r ? LOOK[r.result.state] : null;
  return (
    <li className="flex flex-col overflow-hidden rounded-lg border border-ink-700 bg-ink-900">
      <div className="relative min-h-40 bg-black">
        {r?.photo ? (
          <>
            <img src={r.photo} alt={`Live photo from ${cam.name}. AI sees: ${r.seen ?? "not checked"}`} className="block w-full" />
            <ZoneOverlay zones={r.zones.map((z) => ({ ...z, kind: "include" as const }))} />
            {r.detections.map((d, i) => (
              <span key={i} aria-hidden className="absolute rounded-sm border-2 border-[#22c55e]" style={{ left: `${d.box[0] * 100}%`, top: `${d.box[1] * 100}%`, width: `${(d.box[2] - d.box[0]) * 100}%`, height: `${(d.box[3] - d.box[1]) * 100}%` }}>
                <span className={cx("absolute left-0 whitespace-nowrap bg-[#0f7a37] px-1 text-[10px] font-medium text-white", d.box[1] < 0.08 ? "top-0" : "bottom-full")}>{d.label} {Math.round(d.confidence * 100)}%</span>
              </span>
            ))}
          </>
        ) : (
          <div className="flex min-h-40 items-center justify-center text-ink-400">{res === "waiting" ? <Spinner /> : <ImageOff className="size-6" aria-label="No photo" />}</div>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-4 text-sm">
        <div className="font-medium text-ink-100">{cam.name} <span className="text-xs font-normal text-ink-400">{cam.branch_name}</span></div>
        {res === "waiting" && <p className="text-xs text-ink-300">Taking a photo…</p>}
        {res !== "waiting" && "error" in res && <p className="text-xs text-critical">{res.error}</p>}
        {r && look && (
          <>
            <div className={cx("flex items-center gap-1.5 font-medium", look.tone)}><look.icon className="size-4 shrink-0" aria-hidden /> {r.result.title}</div>
            <p className="text-ink-200"><span className="font-medium">Reason:</span> {r.result.reason}</p>
            {r.seen && <p className="text-xs text-ink-300">AI sees: {r.seen}</p>}
          </>
        )}
        {res !== "waiting" && (
          <div className="mt-auto flex gap-2 pt-2">
            <Button variant="secondary" disabled={busy} onClick={again}>Check again</Button>
            <Link href={`/app/cameras/${cam.id}/ai`} className="inline-flex items-center px-2 text-xs text-accent-300 hover:text-strong">Rules</Link>
          </div>
        )}
      </div>
    </li>
  );
}
