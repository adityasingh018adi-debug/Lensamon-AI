"use client";
/**
 * PPE and hand-hygiene readiness: module status, and a site survey of what each camera looks at with a
 * check of its measured video. The modules themselves are not available yet; nothing here detects
 * anything (docs/05-ppe-and-hygiene-plan.md).
 */
import Link from "next/link";
import { Fragment, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, CircleHelp, CircleX } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { Alert, Badge, Card, CardHeader, EmptyState, Input, PageHeader, Select, Spinner, Table, Td, Th } from "@/components/ui";
import { CameraStatusBadge } from "@/components/camera";

type Check = { id: string; ok: boolean | null; label: string; detail: string };
type Suit = { module: "ppe" | "hand_hygiene"; verdict: "suitable" | "check" | "unsuitable" | "unknown"; checks: Check[] };
type Data = {
  modules: { code: "ppe" | "hand_hygiene"; name: string; status: "planned" | "released"; inPlan: boolean }[];
  roles: string[];
  cameras: { id: string; name: string; branchName: string; status: string; role: string | null; notes: string | null;
    video: { width: number | null; height: number | null; fps: number | null; codec: string | null; usesSubStream: boolean }; suitability: Suit[] }[];
};

const ROLE_LABEL: Record<string, string> = { entry: "Production entry", sink: "Handwashing sink", work_table: "Work table / line", overview: "General view" };
const MOD_SHORT: Record<string, string> = { ppe: "PPE", hand_hygiene: "Hand hygiene" };
const VERDICT: Record<Suit["verdict"], { label: string; tone: "good" | "warning" | "critical" | "neutral" }> = {
  suitable: { label: "Suitable", tone: "good" }, check: { label: "Check", tone: "warning" },
  unsuitable: { label: "Not suitable", tone: "critical" }, unknown: { label: "Not known yet", tone: "neutral" },
};

export default function SiteSurveyPage() {
  const { data, error, reload } = useApi<Data>("/tenant/ai/modules");
  const [open, setOpen] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;

  async function save(camId: string, role: string, note?: string) {
    setSaving(camId); setErr(null);
    try {
      if (!role) await api(`/tenant/cameras/${camId}/placement`, { method: "DELETE" });
      else await api(`/tenant/cameras/${camId}/placement`, { method: "PUT", body: { role, notes: (note ?? "").trim() || null } });
      await reload();
    } catch (e) { setErr(errorMessage(e)); } finally { setSaving(null); }
  }

  const surveyed = data.cameras.filter((c) => c.role).length;
  const ready = (m: string) => data.cameras.filter((c) => c.suitability.find((s) => s.module === m)?.verdict === "suitable").length;

  return (
    <>
      <PageHeader title="PPE & hygiene readiness"
        description="Prepare your sites for PPE and handwashing checks: mark what each camera looks at, and see whether its video is good enough." />
      <div className="mb-4 space-y-3">
        <Alert tone="warning">
          <b>These modules are not available yet.</b> They are switched on only after their models pass a field evaluation on real sites. Until then
          Lensmon does not check PPE or handwashing, and no alerts or reports are produced for them. <Link href="/app/support" className="underline">Contact support</Link> to
          take part in the pilot.
        </Alert>
        {err && <Alert tone="critical">{err}</Alert>}
      </div>

      <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-3">
        {data.modules.map((m) => (
          <Card key={m.code} className="px-5 py-4">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-medium text-strong">{m.name}</div>
              <Badge tone={m.status === "released" ? "good" : "neutral"}>{m.status === "released" ? "Available" : "Planned"}</Badge>
            </div>
            <div className="mt-2 text-xs text-ink-300">
              {m.status === "released" ? (m.inPlan ? "Included in your plan." : "Not included in your plan.") : "Not available yet."}
              {" "}{ready(m.code)} camera{ready(m.code) === 1 ? "" : "s"} ready.
            </div>
          </Card>
        ))}
        <Card className="px-5 py-4">
          <div className="text-sm font-medium text-strong">Site survey</div>
          <div className="mt-2 text-xs text-ink-300">{surveyed} of {data.cameras.length} cameras marked. PPE needs cameras at entries or work tables;
            handwashing needs a camera directly over each sink.</div>
        </Card>
      </div>

      <Card>
        <CardHeader title="Cameras" description="The video details come from the camera's last health checks. Framing (how large hands and heads appear) must be checked by eye." />
        {data.cameras.length === 0 ? (
          <EmptyState title="No cameras yet">Add cameras first, then mark what each one looks at here.</EmptyState>
        ) : (
          <Table>
            <thead><tr><Th>Camera</Th><Th>Looks at</Th><Th>Video analysed</Th><Th>PPE</Th><Th>Hand hygiene</Th><Th /></tr></thead>
            <tbody>
              {data.cameras.map((c) => {
                const v = c.video;
                const isOpen = open === c.id;
                return (
                  <Fragment key={c.id}>
                    <tr className="hover:bg-ink-800/60">
                      <Td><div className="font-medium text-ink-100">{c.name}</div><div className="text-xs text-ink-400">{c.branchName}</div>
                        <div className="mt-1"><CameraStatusBadge status={c.status} /></div></Td>
                      <Td>
                        <Select className="min-w-44" aria-label={`What ${c.name} looks at`} value={c.role ?? ""} disabled={saving === c.id}
                          onChange={(e) => void save(c.id, e.target.value, notes[c.id] ?? c.notes ?? "")}>
                          <option value="">Not marked</option>
                          {data.roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r] ?? r}</option>)}
                        </Select>
                      </Td>
                      <Td className="text-xs text-ink-200">{v.width && v.height ? `${v.width}×${v.height}` : "Not measured"}{v.fps ? ` · ${v.fps} fps` : ""}
                        {v.codec ? ` · ${v.codec}` : ""}{v.usesSubStream ? <div className="text-ink-400">sub-stream</div> : null}</Td>
                      {c.suitability.map((s) => <Td key={s.module}><Badge tone={VERDICT[s.verdict].tone}>{VERDICT[s.verdict].label}</Badge></Td>)}
                      <Td className="text-right">
                        <button type="button" className="inline-flex items-center gap-1 text-xs text-accent-300 hover:text-strong" aria-expanded={isOpen}
                          onClick={() => setOpen(isOpen ? null : c.id)}>{isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />} Details</button>
                      </Td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-ink-900/50">
                        <td colSpan={6} className="px-4 py-4">
                          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            {c.suitability.map((s) => (
                              <div key={s.module}>
                                <div className="mb-2 text-xs font-medium text-ink-200">{MOD_SHORT[s.module]}</div>
                                <ul className="space-y-1.5 text-sm">
                                  {s.checks.map((k) => (
                                    <li key={k.id} className="flex items-start gap-2">
                                      {k.ok === true ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-good" aria-label="Passed" />
                                        : k.ok === false ? <CircleX className="mt-0.5 size-4 shrink-0 text-critical" aria-label="Failed" />
                                        : <CircleHelp className="mt-0.5 size-4 shrink-0 text-ink-400" aria-label="To check" />}
                                      <span><span className="text-ink-100">{k.label}</span><span className="block text-xs text-ink-300">{k.detail}</span></span>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ))}
                          </div>
                          <div className="mt-4 flex max-w-xl items-end gap-2">
                            <label className="flex-1 text-xs text-ink-300">Notes for the site survey
                              <Input className="mt-1" maxLength={500} value={notes[c.id] ?? c.notes ?? ""} placeholder="e.g. Sink by packing line 2, camera 1.5 m above"
                                onChange={(e) => setNotes((p) => ({ ...p, [c.id]: e.target.value }))} disabled={!c.role} />
                            </label>
                            <button type="button" className="rounded-md bg-ink-700 px-3 py-2 text-xs text-strong hover:bg-ink-600 disabled:opacity-50"
                              disabled={!c.role || saving === c.id} onClick={() => void save(c.id, c.role!, notes[c.id] ?? c.notes ?? "")}>Save note</button>
                          </div>
                          {!c.role && <p className="mt-1 text-xs text-ink-400">Mark what the camera looks at to add a note.</p>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
