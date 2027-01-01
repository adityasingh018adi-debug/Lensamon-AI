"use client";
import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { rupees } from "@/lib/format";
import { Alert, Badge, Button, Card, Field, Input, Modal, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";

type Plan = {
  id: string; code: string; name: string; description: string | null; camera_limit: number | null;
  price_monthly_paise: number | null; price_quarterly_paise: number | null; price_yearly_paise: number | null; extra_camera_monthly_paise: number | null;
  features: string[]; trial_days: number; is_custom: boolean; is_public: boolean; is_active: boolean; sort_order: number; live_subscriptions: number;
};

const toPaise = (v: FormDataEntryValue | null) => (v === null || v === "" ? null : Math.round(Number(v) * 100));
const toRs = (p: number | null) => (p === null ? "" : String(p / 100));

export default function PlansPage() {
  const { data, error, reload } = useApi<{ plans: Plan[] }>("/platform/plans");
  const [editing, setEditing] = useState<Plan | "new" | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = {
      name: f.get("name"), description: f.get("description") || null,
      cameraLimit: f.get("cameraLimit") ? Number(f.get("cameraLimit")) : null,
      priceMonthlyPaise: toPaise(f.get("monthly")), priceQuarterlyPaise: toPaise(f.get("quarterly")), priceYearlyPaise: toPaise(f.get("yearly")),
      extraCameraMonthlyPaise: toPaise(f.get("extra")),
      features: String(f.get("features") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
      trialDays: Number(f.get("trialDays") || 0), sortOrder: Number(f.get("sortOrder") || 0),
      isCustom: f.get("isCustom") === "on", isPublic: f.get("isPublic") === "on", isActive: f.get("isActive") === "on",
      ...(editing === "new" ? { code: f.get("code") } : {}),
    };
    setBusy(true);
    setFormError(null);
    try {
      await api(editing === "new" ? "/platform/plans" : `/platform/plans/${(editing as Plan).id}`, { method: editing === "new" ? "POST" : "PATCH", body });
      setEditing(null);
      await reload();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const p = editing && editing !== "new" ? editing : null;

  return (
    <>
      <PageHeader title="Plans & pricing" description="Changes apply to new subscriptions and the public pricing page. Existing subscriptions keep their agreed price."
        actions={<Button onClick={() => { setFormError(null); setEditing("new"); }}><Plus className="size-4" /> New plan</Button>} />
      <Card>
        <Table stack>
          <thead><tr><Th>Plan</Th><Th className="text-right">Cameras</Th><Th className="text-right">Monthly</Th><Th className="text-right">Quarterly</Th><Th className="text-right">Yearly</Th><Th>Visibility</Th><Th className="text-right">Live subs</Th><Th></Th></tr></thead>
          <tbody>
            {data.plans.map((x) => (
              <tr key={x.id}>
                <Td><div className="font-medium text-ink-100">{x.name}</div><div className="font-mono text-xs text-ink-400">{x.code}</div></Td>
                <Td label="Cameras" className="text-right tabular-nums">{x.camera_limit ?? "Custom"}</Td>
                <Td label="Monthly" className="text-right tabular-nums">{rupees(x.price_monthly_paise)}</Td>
                <Td label="Quarterly" className="text-right tabular-nums">{x.price_quarterly_paise === null ? <span className="text-ink-400">Not offered</span> : rupees(x.price_quarterly_paise)}</Td>
                <Td label="Yearly" className="text-right tabular-nums">{rupees(x.price_yearly_paise)}</Td>
                <Td label="Visibility"><div className="flex gap-1.5">{x.is_active ? <Badge tone="good">Active</Badge> : <Badge>Inactive</Badge>}{x.is_public && <Badge tone="accent">Public</Badge>}</div></Td>
                <Td label="Live subs" className="text-right tabular-nums">{x.live_subscriptions}</Td>
                <Td className="text-right"><Button variant="ghost" onClick={() => { setFormError(null); setEditing(x); }} aria-label={`Edit ${x.name}`}><Pencil className="size-4" /></Button></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Modal open={editing !== null} onClose={() => setEditing(null)} title={p ? `Edit ${p.name}` : "New plan"} width="max-w-2xl">
        <form className="space-y-4" onSubmit={save} key={p?.id ?? "new"}>
          {formError && <Alert tone="critical">{formError}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {!p && <Field label="Code" hint="Lowercase, e.g. retail_plus"><Input name="code" required pattern="[a-z0-9_]{2,40}" /></Field>}
            <Field label="Name"><Input name="name" required defaultValue={p?.name} /></Field>
            <Field label="Camera limit" hint="Blank = custom per client"><Input name="cameraLimit" type="number" min={1} defaultValue={p?.camera_limit ?? ""} /></Field>
            <Field label="Trial days"><Input name="trialDays" type="number" min={0} max={90} defaultValue={p?.trial_days ?? 14} /></Field>
            <Field label="Monthly price (₹)"><Input name="monthly" type="number" min={0} defaultValue={toRs(p?.price_monthly_paise ?? null)} /></Field>
            <Field label="Quarterly price (₹)" hint="Blank = not offered"><Input name="quarterly" type="number" min={0} defaultValue={toRs(p?.price_quarterly_paise ?? null)} /></Field>
            <Field label="Yearly price (₹)"><Input name="yearly" type="number" min={0} defaultValue={toRs(p?.price_yearly_paise ?? null)} /></Field>
            <Field label="Extra camera, monthly (₹)"><Input name="extra" type="number" min={0} defaultValue={toRs(p?.extra_camera_monthly_paise ?? null)} /></Field>
            <Field label="Sort order"><Input name="sortOrder" type="number" min={0} defaultValue={p?.sort_order ?? 0} /></Field>
          </div>
          <Field label="Description"><Input name="description" defaultValue={p?.description ?? ""} maxLength={300} /></Field>
          <Field label="Features (comma-separated keys)"><Input name="features" defaultValue={p?.features.join(", ")} /></Field>
          <div className="flex flex-wrap gap-5 text-sm text-ink-200">
            <label className="flex items-center gap-2"><input type="checkbox" name="isActive" defaultChecked={p?.is_active ?? true} /> Active</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="isPublic" defaultChecked={p?.is_public ?? true} /> Show on pricing page</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="isCustom" defaultChecked={p?.is_custom ?? false} /> Custom (Enterprise)</label>
          </div>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setEditing(null)}>Cancel</Button><Button disabled={busy}>Save plan</Button></div>
        </form>
      </Modal>
    </>
  );
}
