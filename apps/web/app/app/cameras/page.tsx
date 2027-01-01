"use client";
import Link from "next/link";
import { useState } from "react";
import { Camera as CameraIcon, HardDrive, ListChecks, KeyRound, MonitorPlay, Pencil, Plus, RefreshCw, Router, Search, Star, Trash2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { relative } from "@/lib/format";
import { Alert, Button, ButtonLink, Card, EmptyState, Input, Modal, PageHeader, Select, Spinner, Table, Td, Th, cx } from "@/components/ui";
import { CameraStatusBadge } from "@/components/camera";
import { CameraWizard, TestReport } from "./CameraWizard";
import { NvrImport } from "./NvrImport";
import { RecorderPassword } from "./RecorderPassword";
import type { Camera, Meta, ProbeReport } from "./types";

export default function CamerasPage() {
  const { can } = useSession();
  const manage = can("cameras.manage");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [branch, setBranch] = useState("");
  const [status, setStatus] = useState("all");
  const qs = new URLSearchParams({ status, ...(branch ? { branchId: branch } : {}), ...(q ? { search: q } : {}) });
  const list = useApi<{ cameras: Camera[] }>(`/tenant/cameras?${qs}`);
  const meta = useApi<Meta>("/tenant/cameras/meta");
  const [wizard, setWizard] = useState<null | "new" | Camera>(null);
  const [nvr, setNvr] = useState(false);
  const [recorderLogin, setRecorderLogin] = useState(false);
  const [removing, setRemoving] = useState<Camera | null>(null);
  const [checking, setChecking] = useState<{ cam: Camera; report: ProbeReport | null; error: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => { await Promise.all([list.reload(), meta.reload()]); };
  const usage = meta.data?.usage;
  const atLimit = !!usage && usage.used >= usage.limit;
  const inactive = !!usage && !["active", "trialing"].includes(usage.subscriptionStatus ?? "");

  async function toggleFav(c: Camera) {
    await api(`/tenant/cameras/${c.id}/favourite`, { method: c.is_favourite ? "DELETE" : "PUT", body: {} }).catch(() => {});
    void list.reload();
  }
  async function check(c: Camera) {
    setChecking({ cam: c, report: null, error: null });
    try { const r = await api<{ report: ProbeReport }>(`/tenant/cameras/${c.id}/check`, { method: "POST" }); setChecking({ cam: c, report: r.report, error: null }); }
    catch (e) { setChecking({ cam: c, report: null, error: errorMessage(e) }); }
    void list.reload();
  }
  async function remove() {
    if (!removing) return;
    setBusy(true); setError(null);
    try { await api(`/tenant/cameras/${removing.id}`, { method: "DELETE" }); setRemoving(null); await reload(); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader title="Cameras"
        description={manage ? "Add, test and manage your cameras." : "Cameras you have access to."}
        actions={manage && <>
          <ButtonLink href="/app/cameras/rules" variant="secondary"><ListChecks className="size-4" /> Standard rules</ButtonLink>
          <ButtonLink href="/app/cameras/edge" variant="secondary"><Router className="size-4" /> Edge devices</ButtonLink>
          {!!usage?.used && <Button variant="secondary" onClick={() => setRecorderLogin(true)}><KeyRound className="size-4" /> Recorder password</Button>}
          <Button variant="secondary" onClick={() => setNvr(true)} disabled={!meta.data || atLimit || inactive || !meta.data.branches.length}
            title={atLimit ? "Camera limit reached" : inactive ? "Subscription inactive" : "Add many cameras from one NVR or DVR"}><HardDrive className="size-4" /> Import from NVR</Button>
          <Button onClick={() => setWizard("new")} disabled={!meta.data || atLimit || inactive || !meta.data.branches.length}
            title={atLimit ? "Camera limit reached" : inactive ? "Subscription inactive" : undefined}><Plus className="size-4" /> Add camera</Button>
        </>} />

      {manage && usage && (
        <Card className="mb-4 flex flex-wrap items-center gap-4 px-4 py-3">
          <div className="min-w-48 flex-1">
            <div className="flex justify-between text-xs"><span className="text-ink-300">Cameras on your plan</span><span className="tabular-nums text-ink-100">{usage.used} of {usage.limit} used</span></div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink-700" role="meter" aria-valuemin={0} aria-valuemax={usage.limit} aria-valuenow={usage.used} aria-label="Camera slots used">
              <div className={cx("h-full rounded-full", atLimit ? "bg-warning" : "bg-accent-500")} style={{ width: `${usage.limit ? Math.min(100, (usage.used / usage.limit) * 100) : 0}%` }} />
            </div>
          </div>
          {atLimit && <p className="text-xs text-warning">All camera slots are in use. <Link href="/app/subscription" className="underline">Upgrade your plan</Link> or remove a camera to add another.</p>}
          {inactive && <p className="text-xs text-critical">Your subscription is not active, so cameras cannot be added.</p>}
          {!meta.data?.branches.length && <p className="text-xs text-ink-300"><Link href="/app/branches" className="underline">Create a branch</Link> before adding cameras.</p>}
        </Card>
      )}

      <Card>
        <form className="flex flex-wrap items-center gap-3 border-b border-ink-700 p-4" onSubmit={(e) => { e.preventDefault(); setQ(search.trim()); }}>
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-ink-400" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or location" className="pl-9" aria-label="Search cameras" />
          </div>
          <Select value={branch} onChange={(e) => setBranch(e.target.value)} className="w-48" aria-label="Filter by branch">
            <option value="">All branches</option>
            {meta.data?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
          <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-44" aria-label="Filter by status">
            <option value="all">Any status</option><option value="online">Online</option><option value="problem">Needs attention</option>
            <option value="offline">Offline</option><option value="unstable">Unstable</option><option value="auth_failed">Login failed</option><option value="not_configured">Waiting for first check</option>
          </Select>
          <Button type="submit" variant="secondary">Search</Button>
        </form>

        {list.error && <div className="p-4"><Alert tone="critical">{list.error}</Alert></div>}
        {!list.data ? <Spinner /> : list.data.cameras.length === 0 ? (
          <EmptyState icon={<CameraIcon className="size-8" />} title={q || branch || status !== "all" ? "No cameras match these filters" : manage ? "No cameras yet" : "No cameras have been shared with you"}
            action={manage && !q && !branch && status === "all" && meta.data?.branches.length && !atLimit ? <Button onClick={() => setWizard("new")}><Plus className="size-4" /> Add your first camera</Button> : undefined}>
            {manage && !q && status === "all" ? "Connect cameras on your site's network through a Lensmon Edge device, or cameras with a public address directly." :
              !manage ? "Ask your company administrator to give you access to cameras." : undefined}
          </EmptyState>
        ) : (
          <Table stack>
            <thead><tr><Th className="w-8"><span className="sr-only">Favourite</span></Th><Th>Camera</Th><Th>Branch</Th><Th>Status</Th><Th>Connection</Th><Th>Video</Th><Th>Last check</Th><Th></Th></tr></thead>
            <tbody>
              {list.data.cameras.map((c) => (
                <tr key={c.id} className="hover:bg-ink-750/40">
                  <Td className="max-sm:float-right"><button className="max-sm:p-2" onClick={() => toggleFav(c)} aria-label={c.is_favourite ? `Remove ${c.name} from favourites` : `Add ${c.name} to favourites`} aria-pressed={c.is_favourite}>
                    <Star className={cx("size-4", c.is_favourite ? "fill-warning text-warning" : "text-ink-400 hover:text-ink-200")} /></button></Td>
                  <Td><Link href={`/app/cameras/${c.id}`} className="font-medium text-ink-100 hover:text-accent-300">{c.name}</Link>
                    {c.location && <div className="text-xs text-ink-400">{c.location}</div>}</Td>
                  <Td label="Branch">{c.branch_name}</Td>
                  <Td label="Status"><CameraStatusBadge status={c.status} />
                    {c.last_error_message && c.status !== "online" && <div className="mt-1 max-w-64 text-xs text-ink-400">{c.last_error_message}</div>}</Td>
                  <Td label="Connection" className="text-xs">{c.connection_mode === "edge" ? <>Edge{c.edge_device_name ? <div className="text-ink-400">{c.edge_device_name}</div> : null}</> : "Direct"}</Td>
                  <Td label="Video" className="whitespace-nowrap text-xs">{c.resolution ? `${c.resolution.replace("x", "×")}` : "—"}{c.video_codec ? <div className="text-ink-400">{c.video_codec}{c.fps ? ` · ${c.fps} fps` : ""}</div> : null}</Td>
                  <Td label="Last check" className="whitespace-nowrap text-xs">{relative(c.last_health_check_at)}</Td>
                  <Td className="whitespace-nowrap text-right">
                    <ButtonLink href={`/app/cameras/${c.id}`} variant="ghost" aria-label={`Watch ${c.name}`}><MonitorPlay className="size-4" /></ButtonLink>
                    {manage && <>
                      {c.connection_mode === "direct" && <Button variant="ghost" onClick={() => check(c)} aria-label={`Check ${c.name} now`} title="Check now"><RefreshCw className="size-4" /></Button>}
                      <Button variant="ghost" onClick={() => setWizard(c)} aria-label={`Edit ${c.name}`}><Pencil className="size-4" /></Button>
                      <Button variant="ghost" onClick={() => { setError(null); setRemoving(c); }} aria-label={`Delete ${c.name}`}><Trash2 className="size-4 text-critical" /></Button>
                    </>}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {nvr && meta.data && <NvrImport meta={meta.data} onClose={() => setNvr(false)} onSaved={() => { setNvr(false); void reload(); }} />}
      {recorderLogin && <RecorderPassword onClose={() => { setRecorderLogin(false); void reload(); }} onSaved={() => { setRecorderLogin(false); void reload(); }} />}
      {wizard && meta.data && <CameraWizard meta={meta.data} camera={wizard === "new" ? undefined : wizard} onClose={() => setWizard(null)} onSaved={() => { setWizard(null); void reload(); }} />}

      <Modal open={!!removing} title="Delete camera" onClose={() => setRemoving(null)}>
        <div className="space-y-4 text-sm">
          {error && <Alert tone="critical">{error}</Alert>}
          <p className="text-ink-200">Delete <b className="text-strong">{removing?.name}</b>? Live view stops, its saved password is erased, and the slot on your plan is freed. Its health history is kept for reports.</p>
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setRemoving(null)}>Cancel</Button><Button variant="danger" onClick={remove} disabled={busy}>{busy ? "Deleting…" : "Delete camera"}</Button></div>
        </div>
      </Modal>

      <Modal open={!!checking} title={`Connection check: ${checking?.cam.name ?? ""}`} onClose={() => setChecking(null)}>
        {checking?.error ? <Alert tone="critical">{checking.error}</Alert> : checking?.report ? <TestReport report={checking.report} /> : <p className="text-sm text-ink-300">Checking the camera…</p>}
      </Modal>
    </>
  );
}
