"use client";
/** Overview: type or say what to do. Moving around happens at once; anything that saves something is confirmed first. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRight, Camera } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { parseCommand, type Command, type CommandCamera } from "@/lib/commands";
import { useApi } from "@/lib/useApi";
import { useSpeech } from "@/lib/speech";
import { useSession } from "@/lib/session";
import { MicButton } from "@/components/MicButton";
import { TaskForm } from "@/components/tasks";
import { Alert, Button, Card, Input } from "@/components/ui";

type Said = { tone: "good" | "warning" | "critical"; text: string; link?: { href: string; text: string } };
type Totals = { cameras: { total: number; online: number; offline: number; unstable: number }; alerts: { pending: number; critical_open: number } };
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function CommandBar({ overview: o }: { overview: Totals }) {
  const router = useRouter();
  const { can } = useSession();
  const cams = useApi<{ cameras: CommandCamera[] }>("/tenant/cameras");
  const cameras = cams.data?.cameras;
  const [text, setText] = useState("");
  const [said, setSaid] = useState<Said | null>(null);
  const [pending, setPending] = useState<Command | null>(null);
  const [task, setTask] = useState<{ title: string; who: string | null; branches: { id: string; name: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);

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
  // The browser offers several hearings of the same words: take the first one that means something.
  const heard = (lines: string[]) => {
    const kind = (l: string) => parseCommand(l, cameras ?? []).kind;
    const best = lines.find((l) => !["unknown", "choose"].includes(kind(l))) ?? lines.find((l) => kind(l) === "choose") ?? lines[0]!;
    setText(best); void run(best);
  };
  const mic = useSpeech({ onText: setText, onFinal: heard, onProblem: (t) => setSaid({ tone: "warning", text: t }) });
  const listen = () => { if (!mic.listening) { setSaid(null); setPending(null); setText(""); } mic.toggle(); };
  const takePhotos = async (c: CommandCamera | null) => {
    setBusy(true);
    try { await api(c ? "/tenant/hygiene/photos" : "/tenant/hygiene/photos/all", { method: "POST", body: c ? { cameraId: c.id } : {} }); setSaid({ tone: "good", text: "Photos are being taken. They appear in Food safety in about a minute.", link: { href: "/app/hygiene", text: "Open food safety" } }); }
    catch (e) { setSaid({ tone: "critical", text: errorMessage(e) }); } finally { setBusy(false); setPending(null); }
  };

  const examples = [cameras?.[0] && `Open ${cameras[0].name}`, "Check all cameras", "How many cameras are offline?", can("alerts.view") && "Open alerts", can("hygiene.record") && "Take photos of all cameras"].filter((x): x is string => !!x);
  return (
    <Card className="mb-5 p-4 sm:p-5">
      <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void run(text); }}>
        {mic.available && <MicButton listening={mic.listening} disabled={!cameras} onClick={listen} />}
        <Input value={text} maxLength={300} onChange={(e) => setText(e.target.value)} className="!h-12 min-w-0 flex-1" aria-label="What should Lensmon do?" placeholder={mic.listening ? "Listening…" : "Open hot kitchen camera"} enterKeyHint="go" autoComplete="off" />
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
      <div className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">{examples.map((x) => <button key={x} type="button" disabled={!cameras} onClick={() => { setText(x); void run(x); }} className="min-h-9 shrink-0 rounded-md border border-ink-600 px-2.5 text-xs text-ink-200 hover:border-ink-400 hover:text-strong">{x}</button>)}</div>
      {mic.available && <p className="mt-3 text-xs text-ink-400">Speak in English. Your browser turns speech into text, in some browsers with its maker&apos;s service (for example Google). Lensmon does not receive or store the sound.</p>}
      {task && <TaskForm draft={{ source: "manual", title: task.title, who: task.who ?? undefined }} branches={task.branches} onClose={() => setTask(null)} />}
    </Card>
  );
}
