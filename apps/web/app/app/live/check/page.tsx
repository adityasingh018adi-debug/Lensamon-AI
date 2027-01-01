"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { ArrowLeft, Check, Maximize2, TriangleAlert } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { parseCommand, parseRound } from "@/lib/commands";
import { useSpeech } from "@/lib/speech";
import { MicButton } from "@/components/MicButton";
import { visibleVideo } from "@/lib/snapshot";
import { relative } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Modal, PageHeader, Select, Spinner, Textarea, cx } from "@/components/ui";
import { CameraStatusBadge, LivePlayer } from "@/components/camera";
import { AiBoxes, useLiveAi } from "@/components/live-ai";
import { CameraArrows, notOk, StandardRules, type Round, type RoundCamera } from "@/components/camera-round";

const BOX = "round-player";

export default function CameraRoundPage() {
  const { can } = useSession();
  const router = useRouter();
  const { data, error, reload } = useApi<Round>("/tenant/camera-round");
  const [id, setId] = useState<string | null>(null);
  const [branch, setBranch] = useState("");
  const [picture, setPicture] = useState(false);
  const [problem, setProblem] = useState<{ cam: RoundCamera; frame: HTMLCanvasElement | null; reason?: string } | null>(null);
  const [note, setNote] = useState<{ tone: "good" | "warning"; text: string } | null>(null);
  const [ticked, setTicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const all = data?.cameras ?? [];
  const branches = [...new Map(all.map((c) => [c.branch_id, c.branch]))];
  const cams = branch ? all.filter((c) => c.branch_id === branch) : all;
  const cam = cams.find((c) => c.id === id) ?? cams[0];
  const ai = useLiveAi(cam ? [cam.id] : [], !problem);

  useEffect(() => {
    if (data && !id) setId(new URLSearchParams(window.location.search).get("camera") ?? data.cameras.find((c) => !c.review)?.id ?? data.cameras[0]?.id ?? null);
  }, [data, id]);
  const go = (next: string, keepNote = false) => { setErr(null); setTicked([]); if (!keepNote) setNote(null); setDone(false); setPicture(false); setId(next); window.history.replaceState(null, "", `?camera=${next}`); };

  // "All OK" is only possible once this camera really shows a picture.
  const camId = cam?.id;
  useEffect(() => {
    setPicture(false);
    const t = setInterval(() => setPicture(!!visibleVideo(document.getElementById(BOX))), 500);
    return () => clearInterval(t);
  }, [camId]);

  /** After a mark: the next camera nobody has marked today, or the result when there is none. A second round simply goes on. */
  const forward = async (from: string) => {
    await reload();
    const i = cams.findIndex((c) => c.id === from), rest = [...cams.slice(i + 1), ...cams.slice(0, i)].find((c) => !c.review);
    if (cams[i]?.review && cams.length > 1) go(cams[(i + 1) % cams.length]!.id, true);
    else if (rest) go(rest.id, true); else { setTicked([]); setDone(true); window.scrollTo({ top: 0, behavior: "smooth" }); }
  };
  const markOk = async () => {
    if (!cam || busy) return;
    if (!visibleVideo(document.getElementById(BOX))) { setNote({ tone: "warning", text: `${cam.name} shows no picture yet, so it cannot be marked OK. Wait a few seconds and tap again. If no picture comes, tap Problem.` }); return; }
    setBusy(true); setErr(null); setNote(null);
    try { await api(`/tenant/camera-round/${cam.id}`, { method: "POST", body: { result: "ok" } }); setNote({ tone: "good", text: `${cam.name}: All OK saved.` }); await forward(cam.id); }
    catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  const openProblem = async (reason?: string) => {
    if (!cam) return;
    const v = visibleVideo(document.getElementById(BOX));
    let frame: HTMLCanvasElement | null = null;
    if (v) {
      const k = Math.min(1, 1280 / v.videoWidth);
      frame = document.createElement("canvas");
      frame.width = Math.round(v.videoWidth * k); frame.height = Math.round(v.videoHeight * k);
      frame.getContext("2d")!.drawImage(v, 0, 0, frame.width, frame.height);
    }
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    setProblem({ cam, frame, reason });
  };

  /** Ticking the last rule is the same as All OK. */
  const tick = (rule: string) => {
    if (!cam) return;
    const next = ticked.includes(rule) ? ticked.filter((r) => r !== rule) : [...ticked, rule];
    setTicked(next); setNote(null);
    if (cam.rules.every((r) => next.includes(r))) void markOk();
  };
  const heard = (lines: string[]) => {
    const line = lines.find((l) => parseRound(l)), c = line ? parseRound(line) : null;
    if (c?.kind === "next") return goRef.current(1);
    if (c?.kind === "previous") return goRef.current(-1);
    if (c && !data?.canMark) return setNote({ tone: "warning", text: "You do not have the right to mark cameras." });
    if (c?.kind === "ok") return void markOk();
    if (c?.kind === "problem") return void openProblem(c.reason ? c.reason.charAt(0).toUpperCase() + c.reason.slice(1) : undefined);
    const list = cams.map((x) => ({ id: x.id, name: x.name, location: x.location, branch_name: x.branch, status: x.status }));
    for (const l of lines) { const k = parseCommand(l, list); if (k.kind === "camera") return go(k.camera.id); if (k.kind === "page") return router.push(k.href); }
    setNote({ tone: "warning", text: `Heard “${lines[0]}”. Here you can say: all OK, next, back, problem floor is dirty, or open and a camera name.` });
  };
  const mic = useSpeech({ onFinal: heard, onProblem: (text) => setNote({ tone: "warning", text }) });

  const goRef = useRef<(step: number) => void>(() => {});
  goRef.current = (step) => { const i = cams.findIndex((c) => c.id === camId); if (i >= 0 && !problem) go(cams[(i + step + cams.length) % cams.length]!.id); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.("input, textarea, select")) return;
      if (e.key === "ArrowRight") goRef.current(1); else if (e.key === "ArrowLeft") goRef.current(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (error && !data) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const seen = cams.filter((c) => c.review).length, bad = cams.filter((c) => c.review?.result === "problem");

  return (
    <>
      <Link href="/app/live" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Live monitoring</Link>
      <PageHeader title="Camera round" description="Look at each camera. Tick the rules, tap All OK, or report a problem."
        actions={branches.length > 1 ? <Select className="!w-48" aria-label="Location" value={branch} onChange={(e) => { setBranch(e.target.value); setDone(false); }}>
          <option value="">All locations</option>{branches.map(([b, n]) => <option key={b} value={b}>{n}</option>)}</Select> : undefined} />
      {!cam ? <Card><EmptyState title="No cameras to show">{can("cameras.manage") ? <>Add cameras on the <Link href="/app/cameras" className="underline">Cameras</Link> page.</> : "Ask your administrator for access to cameras."}</EmptyState></Card> : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="space-y-4 self-start lg:col-span-2">
            {done && (
              <Alert tone={bad.length ? "warning" : "good"}>
                <strong>Round finished: {seen} of {cams.length} cameras checked, {bad.length ? `${bad.length} with a problem` : "all OK"}.</strong>
                {bad.length > 0 && <> <Link href="/app/tasks" className="underline">Open the fix-it tasks</Link></>}
              </Alert>
            )}
            <Card className="overflow-hidden">
              <div id={BOX} className="relative flex aspect-video items-center bg-black [&:fullscreen]:aspect-auto">
                <LivePlayer key={cam.id} cameraId={cam.id} stream="main" className="size-full" overlay={(size) => <AiBoxes ai={ai[cam.id]} size={size} />} />
                <CameraArrows cameras={cams} id={cam.id} onGo={go} />
              </div>
              <div className="space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h2 className="min-w-0 truncate text-base font-semibold text-strong">{cam.name}</h2>
                  <span className="text-xs text-ink-300">{cams.indexOf(cam) + 1} of {cams.length} · {[cam.branch, cam.location].filter(Boolean).join(" · ")}</span>
                  {cam.status !== "online" && <CameraStatusBadge status={cam.status} />}
                  <Button variant="ghost" className="ml-auto" aria-label="Full screen" onClick={() => void document.getElementById(BOX)?.requestFullscreen?.().catch(() => {})}><Maximize2 className="size-4" /></Button>
                </div>
                {data.canMark ? (
                  <div className="flex items-center gap-3">
                    {mic.available && <MicButton listening={mic.listening} onClick={() => { setNote(null); mic.toggle(); }} />}
                    <Button className="min-h-12 flex-1" disabled={busy} onClick={() => void markOk()}><Check className="size-5" /> {busy ? "Saving…" : "All OK"}</Button>
                    <Button className="min-h-12 flex-1" variant="danger" disabled={busy} onClick={() => void openProblem()}><TriangleAlert className="size-5" /> Problem</Button>
                  </div>
                ) : <p className="text-xs text-ink-400">You can look at the cameras. Marking them needs the right to handle alerts or food safety records.</p>}
                <div role="status" className="empty:hidden">{note ? <Alert tone={note.tone}>{note.text}</Alert> : data.canMark && !picture ? <p className="text-xs text-ink-300">Waiting for the picture. If it does not come, tap Problem.</p> : null}</div>
                {mic.listening && <p className="text-xs text-ink-200">Listening. Say: all OK, next, back, or problem and what is wrong.</p>}
                {err && <Alert tone="critical">{err}</Alert>}
                {cam.review && <p className="text-xs text-ink-300">Checked today: <span className="text-ink-100">{cam.review.result === "ok" ? "All OK" : cam.review.reason}</span>, {cam.review.by ?? "deleted user"}, {relative(cam.review.at)}</p>}
                {cam.tasks.length > 0 && (
                  <div><h3 className="text-xs font-medium text-ink-200">Still to solve on this camera</h3>
                    <ul className="mt-1 space-y-1">{cam.tasks.slice(0, 5).map((t) => <li key={t.id}><Link href={`/app/tasks/${t.id}`} className="block min-w-0 break-words py-1 text-sm text-accent-300 hover:text-strong">{t.title}{t.status === "done" ? " (fixed, waiting for your check)" : ""}</Link></li>)}</ul></div>
                )}
              </div>
            </Card>
          </div>
          <div className="space-y-4 self-start">
          <StandardRules cam={cam} manage={can("cameras.manage")} ticked={ticked} onTick={data.canMark ? tick : undefined} onProblem={data.canMark ? (r) => void openProblem(notOk(r)) : undefined} />
          <Card>
            <CardHeader title="Today" description={`${seen} of ${cams.length} checked${bad.length ? `, ${bad.length} with a problem` : ""}`} />
            <ul className="max-h-[34rem] divide-y divide-ink-700/60 overflow-y-auto">
              {cams.map((c) => (
                <li key={c.id}><button type="button" onClick={() => go(c.id)} aria-current={c.id === cam.id} className={cx("flex w-full items-center gap-3 px-5 py-2.5 text-left hover:bg-ink-750/50", c.id === cam.id && "bg-ink-750")}>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm text-ink-100">{c.name}</span>{c.review?.reason && <span className="block truncate text-xs text-ink-300">{c.review.reason}</span>}</span>
                  <Badge tone={!c.review ? "neutral" : c.review.result === "ok" ? "good" : "critical"} dot>{!c.review ? "Not checked" : c.review.result === "ok" ? "OK" : "Problem"}</Badge>
                </button></li>
              ))}
            </ul>
          </Card>
          </div>
        </div>
      )}
      {problem && <ProblemForm {...problem} photoDays={data.photoDays} onClose={() => setProblem(null)} onSaved={async () => { const from = problem.cam.id; setProblem(null); setNote({ tone: "good", text: `${problem.cam.name}: problem saved as a fix-it task.` }); await forward(from); }} />}
    </>
  );
}

/** The picture that was on screen, a red circle where the person taps, and the reason. */
function ProblemForm({ cam, frame, reason: first, photoDays, onClose, onSaved }: { cam: RoundCamera; frame: HTMLCanvasElement | null; reason?: string; photoDays: number; onClose: () => void; onSaved: () => Promise<void> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [marks, setMarks] = useState<[number, number][]>([]);
  const [reason, setReason] = useState(first ?? "");
  const [who, setWho] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const people = useApi<{ people: { id: string; name: string }[] }>(`/tenant/camera-round/${cam.id}/people`);
  useEffect(() => {
    const g = canvas.current?.getContext("2d");
    if (!g || !frame) return;
    g.drawImage(frame, 0, 0);
    for (const [x, y] of marks) for (const [w, color] of [[10, "#000"], [6, "#ff3b3b"]] as const) {
      g.beginPath(); g.arc(x * frame.width, y * frame.height, frame.width * 0.07, 0, Math.PI * 2);
      g.lineWidth = (w * frame.width) / 1280; g.strokeStyle = color; g.stroke();
    }
  }, [frame, marks]);
  const tap = (e: MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMarks((m) => [...m.slice(-7), [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]]);
  };
  return (
    <Modal open title={`Problem on ${cam.name}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try {
          const photoJpeg = frame ? canvas.current!.toDataURL("image/jpeg", 0.85).split(",")[1] : undefined;
          await api(`/tenant/camera-round/${cam.id}`, { method: "POST", body: { result: "problem", reason, assigneeId: who || null, photoJpeg } });
          await onSaved();
        } catch (x) { setErr(errorMessage(x)); setBusy(false); }
      }}>
        {frame ? (
          <div>
            <canvas ref={canvas} width={frame.width} height={frame.height} onClick={tap} className="w-full cursor-crosshair rounded-lg bg-black" aria-label="Picture from the camera. Tap the problem to circle it." />
            <div className="mt-1 flex min-h-9 items-center justify-between gap-2 text-xs text-ink-300">Tap the picture to circle the problem.{marks.length > 0 && <Button type="button" variant="ghost" onClick={() => setMarks((m) => m.slice(0, -1))}>Undo circle</Button>}</div>
          </div>
        ) : <Alert tone="warning">There is no picture from this camera now. The problem is saved without a photo.</Alert>}
        <Field label="What is wrong?"><Textarea rows={2} required minLength={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="flex flex-wrap gap-2">{cam.rules.map((r) => <button key={r} type="button" onClick={() => setReason((x) => (x.includes(r) ? x : x.trim() ? `${x.trim()}\n${notOk(r)}` : notOk(r)).slice(0, 500))}
          className="min-h-9 rounded-md border border-ink-600 px-2.5 py-1 text-left text-xs text-ink-200 hover:border-ink-400 hover:text-strong">{r}</button>)}</div>
        <Field label="Who fixes it?" hint="They get a message."><Select value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">Anyone</option>{people.data?.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        {err && <Alert tone="critical">{err}</Alert>}
        {frame && <p className="text-xs text-ink-400">The photo is deleted after {photoDays === 1 ? "24 hours" : `${photoDays} days`}. The task stays.</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={busy || reason.trim().length < 2}>{busy ? "Saving…" : "Save and next"}</Button></div>
      </form>
    </Modal>
  );
}
