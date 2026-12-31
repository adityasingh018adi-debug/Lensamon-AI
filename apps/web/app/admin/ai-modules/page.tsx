"use client";
/**
 * Super Admin: add-on AI modules. Releasing one makes it usable by customers whose plan includes it.
 * The API refuses a release without an active model of the right kind and an evaluation report.
 */
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { relative } from "@/lib/format";
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Modal, PageHeader, Select, Spinner } from "@/components/ui";

type Mod = { code: string; name: string; status: "planned" | "released"; evaluation_report: string | null; released_at: string | null;
  model_id: string | null; model_name: string | null; model_version: string | null; model_licence: string | null; rules: number };
type Model = { id: string; name: string; version: string; task: string; licence: string };
const TASK: Record<string, string> = { ppe: "classification", hand_hygiene: "action_recognition" };
const FEATURE: Record<string, string> = { ppe: "ai_ppe", hand_hygiene: "ai_hand_hygiene" };

export default function AiModulesPage() {
  const { data, error, reload } = useApi<{ modules: Mod[]; candidateModels: Model[] }>("/platform/ai-modules");
  const [releasing, setReleasing] = useState<Mod | null>(null);
  const [withdrawing, setWithdrawing] = useState<Mod | null>(null);
  const [modelId, setModelId] = useState("");
  const [report, setReport] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;

  async function send(code: string, body: object, done: () => void) {
    setBusy(true); setErr(null);
    try { await api(`/platform/ai-modules/${code}`, { method: "PATCH", body }); done(); await reload(); }
    catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  const models = (m: Mod) => data.candidateModels.filter((x) => x.task === TASK[m.code]);

  return (
    <>
      <PageHeader title="AI modules" description="Add-on modules stay planned until a licensed model passes its field evaluation. See docs/05-ppe-and-hygiene-plan.md." />
      {err && !releasing && !withdrawing && <div className="mb-4"><Alert tone="critical">{err}</Alert></div>}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {data.modules.map((m) => (
          <Card key={m.code}>
            <CardHeader title={m.name} action={<Badge tone={m.status === "released" ? "good" : "neutral"}>{m.status === "released" ? "Released" : "Planned"}</Badge>} />
            <div className="space-y-2 px-5 pb-5 text-sm text-ink-200">
              {m.status === "released" ? <>
                <p>Model: <b className="text-white">{m.model_name} {m.model_version}</b> ({m.model_licence})</p>
                <p>Evaluation: <span className="text-ink-100">{m.evaluation_report}</span></p>
                <p className="text-xs text-ink-400">Released {relative(m.released_at)} · {m.rules} customer rule{m.rules === 1 ? "" : "s"}</p>
              </> : <p className="text-ink-300">Customers cannot create these rules and the AI service receives none.</p>}
              <p className="text-xs text-ink-400">Plans need the feature <code className="text-ink-200">{FEATURE[m.code]}</code> (Plans &amp; pricing) for customers to use it once released.</p>
              <div className="pt-2">
                {m.status === "released"
                  ? <Button variant="danger" onClick={() => { setErr(null); setWithdrawing(m); }}>Withdraw</Button>
                  : <Button onClick={() => { setErr(null); setModelId(""); setReport(""); setReleasing(m); }}>Release…</Button>}
              </div>
            </div>
          </Card>
        ))}
      </div>

      <Modal open={!!releasing} title={`Release ${releasing?.name ?? ""}`} onClose={() => setReleasing(null)}>
        {releasing && (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void send(releasing.code, { status: "released", modelId, evaluationReport: report }, () => setReleasing(null)); }}>
            {err && <Alert tone="critical">{err}</Alert>}
            <Alert tone="warning">Release only after the field evaluation meets the targets in the plan and the report is published. Customers on plans with this feature can then create rules.</Alert>
            <Field label="Model" hint={`Active ${TASK[releasing.code].replace("_", " ")} models registered by the AI service.`}>
              <Select required value={modelId} onChange={(e) => setModelId(e.target.value)}>
                <option value="">{models(releasing).length ? "Choose…" : "No suitable model registered"}</option>
                {models(releasing).map((x) => <option key={x.id} value={x.id}>{x.name} {x.version} ({x.licence})</option>)}
              </Select>
            </Field>
            <Field label="Evaluation report" hint="Where the published evaluation is, e.g. docs/ai-evaluation.md#hand-hygiene">
              <Input required minLength={3} maxLength={500} value={report} onChange={(e) => setReport(e.target.value)} />
            </Field>
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setReleasing(null)}>Cancel</Button>
              <Button disabled={busy || !modelId || report.trim().length < 3}>Release</Button></div>
          </form>
        )}
      </Modal>
      <Modal open={!!withdrawing} title={`Withdraw ${withdrawing?.name ?? ""}?`} onClose={() => setWithdrawing(null)}>
        {withdrawing && (
          <div className="space-y-4 text-sm text-ink-200">
            {err && <Alert tone="critical">{err}</Alert>}
            <p>Customers&apos; {withdrawing.rules} existing rule{withdrawing.rules === 1 ? "" : "s"} are kept but stop being sent to the AI service, and no new rules can be created.</p>
            <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setWithdrawing(null)}>Cancel</Button>
              <Button variant="danger" disabled={busy} onClick={() => void send(withdrawing.code, { status: "planned" }, () => setWithdrawing(null))}>Withdraw</Button></div>
          </div>
        )}
      </Modal>
    </>
  );
}
