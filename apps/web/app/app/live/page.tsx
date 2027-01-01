"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Camera as CameraIcon, ChevronLeft, ChevronRight, ClipboardCheck, Grid2x2, History, SlidersHorizontal, Grid3x3, LayoutGrid, Maximize, Maximize2, Square, Star } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { saveSnapshot } from "@/lib/snapshot";
import { useSession } from "@/lib/session";
import { Alert, Button, Card, EmptyState, ButtonLink, PageHeader, Select, Spinner, cx } from "@/components/ui";
import { CameraStatusBadge, LivePlayer, NoVideo } from "@/components/camera";
import { AiBoxes, AiChip, useLiveAi } from "@/components/live-ai";
import type { Camera, Meta } from "../cameras/types";

const LAYOUTS = [
  { n: 1, cols: "grid-cols-1", icon: Square, label: "1 camera" },
  { n: 4, cols: "grid-cols-1 sm:grid-cols-2", icon: Grid2x2, label: "4 cameras" },
  { n: 9, cols: "grid-cols-2 lg:grid-cols-3", icon: Grid3x3, label: "9 cameras" },
  { n: 16, cols: "grid-cols-2 md:grid-cols-3 xl:grid-cols-4", icon: LayoutGrid, label: "16 cameras" },
] as const;

const TOOL = "rounded bg-black/65 p-1.5 text-strong hover:bg-accent-600";

export default function LivePage() {
  const { can } = useSession();
  const [layout, setLayout] = useState<number>(4);
  const [page, setPage] = useState(0);
  const [branch, setBranch] = useState("");
  const [favOnly, setFavOnly] = useState(false);
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [fullTile, setFullTile] = useState<string | null>(null);
  const [boxes, setBoxes] = useState(true);
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 2500); return () => clearTimeout(t); }, [note]);
  const snap = async (id: string, name: string) => setNote({ id, text: (await saveSnapshot(document.getElementById(`tile-${id}`), name)) ? "Photo saved to your downloads" : "No picture to save yet" });
  const qs = new URLSearchParams({ ...(branch ? { branchId: branch } : {}), ...(favOnly ? { favourites: "1" } : {}), ...(onlineOnly ? { status: "online" } : {}) });
  const { data, error } = useApi<{ cameras: Camera[] }>(`/tenant/cameras?${qs}`);
  const meta = useApi<Meta>("/tenant/cameras/meta");

  useEffect(() => { setBoxes(localStorage.getItem("lm.liveAi") !== "off"); const s = Number(localStorage.getItem("lm.liveLayout")); if ([1, 4, 9, 16].includes(s)) setLayout(s); }, []);
  useEffect(() => { localStorage.setItem("lm.liveLayout", String(layout)); setPage(0); }, [layout]);
  useEffect(() => setPage(0), [branch, favOnly, onlineOnly]);
  useEffect(() => {
    const onFs = () => setFullTile(document.fullscreenElement?.getAttribute("data-camera") ?? null);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const cams = useMemo(() => data?.cameras ?? [], [data]);
  const pages = Math.max(1, Math.ceil(cams.length / layout));
  const shown = cams.slice(page * layout, page * layout + layout);
  const cfg = LAYOUTS.find((l) => l.n === layout)!;
  const live = meta.data?.liveVideoAvailable ?? true;

  const ai = useLiveAi(shown.map((c) => c.id), live);
  const notReady = shown.filter((c) => ai[c.id]?.state === "off" || ai[c.id]?.state === "no_rules").length;

  const goFull = (id: string) => void document.getElementById(id)?.requestFullscreen?.().catch(() => {});

  return (
    <>
      <PageHeader title="Live monitoring" description="Grid tiles use each camera's lower-bandwidth stream; full screen switches to full quality."
        actions={<><ButtonLink href="/app/live/check"><ClipboardCheck className="size-4" /> Check all cameras</ButtonLink>
          <Button variant="secondary" onClick={() => goFull("live-wall")} disabled={!shown.length}><Maximize className="size-4" /> Full-screen wall</Button></>} />

      <Card className="mb-4 flex flex-wrap items-center gap-3 px-4 py-3">
        <div className="flex rounded-lg border border-ink-600 p-0.5" role="group" aria-label="Grid layout">
          {LAYOUTS.map(({ n, icon: Icon, label }) => (
            <button key={n} onClick={() => setLayout(n)} aria-pressed={layout === n} aria-label={label} title={label}
              className={cx("rounded-md px-2.5 py-1.5", layout === n ? "bg-accent-500 text-white" : "text-ink-300 hover:text-strong")}><Icon className="size-4" /></button>
          ))}
        </div>
        <Select value={branch} onChange={(e) => setBranch(e.target.value)} className="!w-48" aria-label="Branch">
          <option value="">All locations</option>
          {meta.data?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
        <label className="flex items-center gap-2 text-sm text-ink-200"><input type="checkbox" checked={favOnly} onChange={(e) => setFavOnly(e.target.checked)} /><Star className="size-3.5 text-warning" aria-hidden /> Favourites</label>
        <label className="flex items-center gap-2 text-sm text-ink-200"><input type="checkbox" checked={onlineOnly} onChange={(e) => setOnlineOnly(e.target.checked)} /> Online only</label>
        <label className="flex items-center gap-2 text-sm text-ink-200"><input type="checkbox" checked={boxes} onChange={(e) => { setBoxes(e.target.checked); localStorage.setItem("lm.liveAi", e.target.checked ? "on" : "off"); }} /> Show AI boxes</label>
        <div className="ml-auto flex items-center gap-2 text-xs text-ink-300">
          <Button variant="ghost" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} aria-label="Previous page"><ChevronLeft className="size-4" /></Button>
          <span className="tabular-nums">Page {page + 1} of {pages} · {cams.length} camera{cams.length === 1 ? "" : "s"}</span>
          <Button variant="ghost" onClick={() => setPage((p) => Math.min(pages - 1, p + 1))} disabled={page >= pages - 1} aria-label="Next page"><ChevronRight className="size-4" /></Button>
        </div>
      </Card>

      {notReady > 0 && can("cameras.manage") && (
        <div className="mb-4"><Alert tone="warning"><strong>AI is not set up on {notReady} of the cameras shown here</strong>, so nothing is highlighted on them. <Link href="/app/ai" className="underline">Start AI on all cameras</Link>.</Alert></div>
      )}

      {error ? <p className="text-sm text-critical">{error}</p> : !data ? <Spinner /> : !live ? (
        <Card><EmptyState title="Live video is not enabled yet">The video gateway has not been configured on this Lensmon AI installation.</EmptyState></Card>
      ) : shown.length === 0 ? (
        <Card><EmptyState title={favOnly || onlineOnly || branch ? "No cameras match these filters" : "No cameras to show"}>
          {!favOnly && !onlineOnly && !branch && (can("cameras.manage") ? <>Add cameras on the <Link href="/app/cameras" className="underline">Cameras</Link> page.</> : "Ask your administrator for access to cameras.")}
        </EmptyState></Card>
      ) : (
        <div id="live-wall" className={cx("grid gap-2", cfg.cols, "[&:fullscreen]:content-center [&:fullscreen]:bg-black [&:fullscreen]:p-2")}>
          {shown.map((c) => {
            const tileId = `tile-${c.id}`;
            const isFull = fullTile === c.id;
            return (
              <div key={c.id} id={tileId} data-camera={c.id} className="group relative aspect-video overflow-hidden rounded-lg border border-ink-700 bg-black [&:fullscreen]:rounded-none [&:fullscreen]:border-0">
                <LivePlayer key={`${c.id}-${isFull ? "main" : "sub"}`} cameraId={c.id} stream={isFull || layout === 1 ? "main" : "sub"} className="size-full"
                  overlay={boxes ? (size) => <AiBoxes ai={ai[c.id]} size={size} /> : undefined} />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-black/80 to-transparent px-2.5 pb-2 pt-6">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-strong">{c.is_favourite && <Star className="mr-1 inline size-3 fill-warning text-warning" aria-label="Favourite" />}{c.name}</div>
                    <div className="truncate text-[10px] text-ink-300">{c.branch_name}{c.location ? ` · ${c.location}` : ""}</div>
                  </div>
                  <span className="flex min-w-0 shrink-0 flex-col items-end gap-1"><AiChip ai={ai[c.id]} cameraId={c.id} manage={can("cameras.manage")} status={c.status} />
                  {c.status !== "online" && <span className="pointer-events-auto"><CameraStatusBadge status={c.status} /></span>}</span>
                </div>
                {note?.id === c.id && <div role="status" className="lm-pop absolute inset-x-0 top-1/2 mx-auto w-fit rounded bg-black/80 px-3 py-1.5 text-xs text-strong">{note.text}</div>}
                <div className="absolute right-2 top-2 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                  <Link href={`/app/live/check?camera=${c.id}`} className={TOOL} aria-label={`Check ${c.name}: OK or problem`} title="Check: OK or problem"><ClipboardCheck className="size-3.5" /></Link>
                  <button onClick={() => void snap(c.id, c.name)} className={TOOL} aria-label={`Save a photo from ${c.name}`} title="Save a photo"><CameraIcon className="size-3.5" /></button>
                  {can("alerts.view") && <Link href={`/app/alerts?camera=${c.id}`} className={TOOL} aria-label={`Alert history of ${c.name}`} title="Alert history"><History className="size-3.5" /></Link>}
                  <Link href={`/app/cameras/${c.id}`} className={TOOL} aria-label={`Details and diagnostics of ${c.name}`} title="Details and diagnostics"><SlidersHorizontal className="size-3.5" /></Link>
                  <button onClick={() => (isFull ? document.exitFullscreen() : goFull(tileId))} className={TOOL} title={isFull ? "Exit full screen" : "Full screen"} aria-label={isFull ? `Exit full screen` : `Full screen ${c.name}`}><Maximize2 className="size-3.5" /></button>
                </div>
              </div>
            );
          })}
          {layout > 1 && shown.length < layout && Array.from({ length: layout - shown.length }).map((_, i) => (
            <div key={`empty-${i}`} className="hidden aspect-video rounded-lg border border-dashed border-ink-700 sm:block"><NoVideo>Empty slot</NoVideo></div>
          ))}
        </div>
      )}
      {shown.length > 0 && live && <p className="mt-3 text-xs text-ink-400">Green: person or vehicle (dashed when AI is less sure). Blue: watched zone. Red: alert. Boxes follow the video about 1 to 2 seconds behind. AI does not know who a person is.</p>}
    </>
  );
}
