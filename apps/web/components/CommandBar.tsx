"use client";
/** Overview: type or say what to do. Moving around happens at once; anything that saves something is confirmed first. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Camera, Mic, Square } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { parseCommand, type Command, type CommandCamera } from "@/lib/commands";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { TaskForm } from "@/components/tasks";
import { Alert, Button, Card, Input, cx } from "@/components/ui";

type Heard = { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> };
type Recognition = { lang: string; interimResults: boolean; maxAlternatives: number; start(): void; stop(): void; abort(): void; onresult: ((e: Heard) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null };
const speech = (): (new () => Recognition) | undefined => { const w = window as unknown as Record<string, new () => Recognition>; return w.SpeechRecognition ?? w.webkitSpeechRecognition; };
const VOICE_ERROR: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it for this site in the browser, then tap again.", "service-not-allowed": "This browser does not allow voice here. Type the command, or use the microphone on your phone keyboard.",
  "no-speech": "Nothing was heard. Tap the microphone and speak again.", "audio-capture": "No microphone was found.", network: "The browser's voice service could not be reached. Type the command instead.",
};
type Said = { tone: "good" | "warning" | "critical"; text: string; link?: { href: string; text: string } };
type Totals = { cameras: { total: number; online: number; offline: number; unstable: number }; alerts: { pending: number; critical_open: number } };
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function CommandBar({ overview: o }: { overview: Totals }) {
  const router = useRouter();
  const { can } = useSession();
  const cams = useApi<{ cameras: CommandCamera[] }>("/tenant/cameras");
  const cameras = cams.data?.cameras;
  const [text, setText] = useState("");
  const [voice, setVoice] = useState(false);
  const [listening, setListening] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [pending, setPending] = useState<Command | null>(null);
  const [task, setTask] = useState<{ title: string; who: string | null; branches: { id: string; name: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const rec = useRef<Recognition | null>(null);
  useEffect(() => { setVoice(!!speech()); return () => { if (rec.current) { rec.current.onend = rec.current.onresult = rec.current.onerror = null; rec.current.abort(); } }; }, []);

  const openCamera = (c: CommandCamera, check: boolean) => router.push(check ? `/app/live/check?camera=${c.id}` : `/app/cameras/${c.id}`);
  const run = async (line: string) => {
    if (!line.trim() || !cameras) return;
    setSaid(null); setPending(null);
    const cmd = parseCommand(line, cameras);
    if (cmd.kind === "camera") return openCamera(cmd.camera, cmd.check);
    if (cmd.kind === "page") return router.push(cmd.href);
    if (cmd.kind === "choose") return setPending(cmd);
    if (cmd.kind === "photos") return can("hygiene.record") ? setPending(cmd) : setSaid({ tone: "warning", text: "You do not have the right to take kitchen photos." });
    if (cmd.kind === "status") {
      const down = cameras.filter((c) => ["offline", "auth_failed", "error"].includes(c.status)).map((c) => c.name);
      return setSaid({ tone: down.length || o.alerts.pending ? "warning" : "good", text: `${o.cameras.online} of ${o.cameras.total} cameras are online.${down.length ? ` Not working: ${down.slice(0, 8).join(", ")}${down.length > 8 ? ` and ${down.length - 8} more` : ""}.` : ""} ${count(o.alerts.pending, "open alert")}${o.alerts.critical_open ? `, ${o.alerts.critical_open} critical` : ""}.`,
        link: o.alerts.pending && can("alerts.view") ? { href: "/app/alerts", text: "Open alerts" } : down.length ? { href: "/app/health", text: "Camera health" } : undefined });
    }
    if (cmd.kind === "task") {
      setBusy(true);
      try {
        const t = await api<{ branches: { id: string; name: string }[]; canWork: boolean }>("/tenant/tasks");
        if (!t.canWork) setSaid({ tone: "warning", text: "You do not have the right to give tasks." });
        else if (!t.branches.length) setSaid({ tone: "warning", text: "Add a location first." });
        else setTask({ title: cmd.title, who: cmd.who, branches: t.branches });
      } catch (e) { setSaid({ tone: "critical", text: errorMessage(e) }); } finally { setBusy(false); }
      return;
    }
    setSaid(cmd.aboutCamera ? { tone: "warning", text: `No camera matches “${line.trim()}”. Cameras are found by their name.`, link: { href: "/app/cameras", text: can("cameras.manage") ? "See or change camera names" : "See camera names" } }
      : { tone: "warning", text: `I did not understand “${line.trim()}”. Try one of the examples. Nothing can be deleted or switched off from here.` });
  };
  // The voice handler outlives a render, so it always calls the newest version.
  const latest = useRef(run); latest.current = run;

  const listen = () => {
    if (listening) { rec.current?.stop(); return; }
    const S = speech(); if (!S) return;
    const r = new S(); rec.current = r;
    r.lang = "en-IN"; r.interimResults = true; r.maxAlternatives = 4;
    r.onresult = (e) => {
      const result = e.results[e.resultIndex]!, lines = Array.from(result, (x) => x.transcript);
      setText(lines[0]!.trim());
      if (!result.isFinal) return;
      // The browser offers several hearings of the same words: take the first one that means something.
      const best = lines.find((l) => { const k = parseCommand(l, cameras ?? []).kind; return k !== "unknown" && k !== "choose"; }) ?? lines.find((l) => parseCommand(l, cameras ?? []).kind === "choose") ?? lines[0]!;
      setText(best.trim()); void latest.current(best);
    };
    r.onerror = (e) => { if (e.error !== "aborted") setSaid({ tone: "warning", text: VOICE_ERROR[e.error] ?? "Voice did not work. Type the command instead." }); };
    r.onend = () => setListening(false);
    setSaid(null); setPending(null); setText("");
    try { r.start(); setListening(true); } catch { setSaid({ tone: "warning", text: VOICE_ERROR["service-not-allowed"]! }); }
  };
  const takePhotos = async (c: CommandCamera | null) => {
    setBusy(true);
    try { await api(c ? "/tenant/hygiene/photos" : "/tenant/hygiene/photos/all", { method: "POST", body: c ? { cameraId: c.id } : {} }); setSaid({ tone: "good", text: "Photos are being taken. They appear in Food safety in about a minute.", link: { href: "/app/hygiene", text: "Open food safety" } }); }
    catch (e) { setSaid({ tone: "critical", text: errorMessage(e) }); } finally { setBusy(false); setPending(null); }
  };

  const examples = [cameras?.[0] && `Open ${cameras[0].name}`, "Check all cameras", "How many cameras are offline?", can("alerts.view") && "Open alerts", can("hygiene.record") && "Take photos of all cameras"].filter((x): x is string => !!x);
  return (
    <Card className="mb-5 p-4 sm:p-5">
      <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void run(text); }}>
        {voice && <button type="button" onClick={listen} disabled={!cameras} aria-pressed={listening} aria-label={listening ? "Stop listening" : "Speak a command"} title={listening ? "Stop listening" : "Speak a command"}
          className={cx("grid size-12 shrink-0 place-items-center rounded-full text-white disabled:opacity-50", listening ? "animate-pulse bg-critical motion-reduce:animate-none" : "bg-accent-600 hover:bg-accent-500")}>{listening ? <Square className="size-5" aria-hidden /> : <Mic className="size-5" aria-hidden />}</button>}
        <Input value={text} maxLength={300} onChange={(e) => setText(e.target.value)} className="!h-12 min-w-0 flex-1" aria-label="What should Lensmon do?" placeholder={listening ? "Listening…" : "Open hot kitchen camera"} enterKeyHint="go" autoComplete="off" />
        <Button className="min-h-12" disabled={busy || !cameras || !text.trim()} aria-label="Do it"><ArrowRight className="size-5" /></Button>
      </form>
      <div aria-live="polite" className="[&:not(:empty)]:mt-3">
        {cams.error && <Alert tone="critical">{cams.error}</Alert>}
        {said && <Alert tone={said.tone}>{said.text}{said.link && <> <Link href={said.link.href} className="underline">{said.link.text}</Link></>}</Alert>}
        {pending?.kind === "choose" && <div><p className="mb-2 text-sm text-ink-200">Which camera?</p><div className="flex flex-wrap gap-2">{pending.cameras.map((c) =>
          <Button key={c.id} type="button" variant="secondary" onClick={() => openCamera(c, pending.check)}><Camera className="size-4" /> {c.name}</Button>)}</div></div>}
        {pending?.kind === "photos" && <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-ink-100">Take a photo from {pending.camera?.name ?? "every camera chosen for photos"} now?</span>
          <Button type="button" disabled={busy} onClick={() => void takePhotos(pending.camera)}>Take photos</Button><Button type="button" variant="ghost" onClick={() => setPending(null)}>Cancel</Button></div>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">{examples.map((x) => <button key={x} type="button" disabled={!cameras} onClick={() => { setText(x); void run(x); }} className="min-h-9 rounded-md border border-ink-600 px-2.5 text-xs text-ink-200 hover:border-ink-400 hover:text-white">{x}</button>)}</div>
      {voice && <p className="mt-3 text-xs text-ink-400">Speak in English. Your browser turns speech into text, in some browsers with its maker&apos;s service (for example Google). Lensmon does not receive or store the sound.</p>}
      {task && <TaskForm draft={{ source: "manual", title: task.title, who: task.who ?? undefined }} branches={task.branches} onClose={() => setTask(null)} />}
    </Card>
  );
}
