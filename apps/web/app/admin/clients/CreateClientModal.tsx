"use client";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { rupees } from "@/lib/format";
import { Alert, Button, Field, Input, Modal, Select } from "@/components/ui";
import { InviteResult } from "@/components/InviteResult";
export { InviteResult };

export type Plan = {
  id: string; code: string; name: string; camera_limit: number | null; is_custom: boolean; is_active: boolean;
  price_monthly_paise: number | null; price_quarterly_paise: number | null; price_yearly_paise: number | null; trial_days: number;
};

/** Subscription fields shared by "new client" and "change subscription". */
export function SubscriptionFields({ plans, value, onChange }: {
  plans: Plan[];
  value: { planCode: string; billingCycle: string; mode: string; cameraLimit: string; pricePaise: string; trialDays: string };
  onChange: (v: typeof value) => void;
}) {
  const plan = plans.find((p) => p.code === value.planCode);
  const listPrice = plan ? (value.billingCycle === "monthly" ? plan.price_monthly_paise : value.billingCycle === "quarterly" ? plan.price_quarterly_paise : value.billingCycle === "yearly" ? plan.price_yearly_paise : null) : null;
  const set = (k: keyof typeof value) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field label="Plan">
        <Select value={value.planCode} onChange={set("planCode")}>
          {plans.filter((p) => p.is_active).map((p) => <option key={p.code} value={p.code}>{p.name}{p.camera_limit ? ` · ${p.camera_limit} cameras` : " · custom"}</option>)}
        </Select>
      </Field>
      <Field label="Type">
        <Select value={value.mode} onChange={set("mode")}>
          <option value="trial">Free trial</option>
          <option value="active">Paid / arranged subscription</option>
        </Select>
      </Field>
      {value.mode === "trial" ? (
        <Field label="Trial length (days)" hint={`Plan default: ${plan?.trial_days ?? 14} days`}><Input type="number" min={1} max={90} value={value.trialDays} onChange={set("trialDays")} placeholder={String(plan?.trial_days ?? 14)} /></Field>
      ) : (
        <Field label="Billing cycle">
          <Select value={value.billingCycle} onChange={set("billingCycle")}>
            <option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="yearly">Yearly</option>
          </Select>
        </Field>
      )}
      <Field label="Camera limit" hint={plan?.camera_limit ? `Plan default: ${plan.camera_limit}` : "Required for custom plans"}>
        <Input type="number" min={0} max={10000} value={value.cameraLimit} onChange={set("cameraLimit")} placeholder={plan?.camera_limit ? String(plan.camera_limit) : ""} />
      </Field>
      {value.mode === "active" && (
        <Field label="Agreed price (₹, excl. GST)" hint={listPrice !== null ? `List price: ${rupees(listPrice)}. Leave blank to use it.` : "This plan has no list price for this cycle; enter one."}>
          <Input type="number" min={0} step="1" value={value.pricePaise} onChange={set("pricePaise")} placeholder={listPrice !== null ? String(listPrice / 100) : ""} />
        </Field>
      )}
    </div>
  );
}

export const toSubscriptionBody = (v: { planCode: string; billingCycle: string; mode: string; cameraLimit: string; pricePaise: string; trialDays: string }) => ({
  planCode: v.planCode,
  billingCycle: v.mode === "trial" ? "monthly" : v.billingCycle,
  mode: v.mode,
  ...(v.cameraLimit ? { cameraLimit: Number(v.cameraLimit) } : {}),
  ...(v.mode === "active" && v.pricePaise ? { pricePaise: Math.round(Number(v.pricePaise) * 100) } : {}),
  ...(v.mode === "trial" && v.trialDays ? { trialDays: Number(v.trialDays) } : {}),
});

export function CreateClientModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const { data: plansData } = useApi<{ plans: Plan[] }>(open ? "/platform/plans" : null);
  const [sub, setSub] = useState({ planCode: "starter", billingCycle: "monthly", mode: "trial", cameraLimit: "", pricePaise: "", trialDays: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tenant: { id: string; name: string }; invitation: { emailed: boolean; link: string | null } } | null>(null);

  const close = () => { setResult(null); setError(null); onClose(); };

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError(null);
    try {
      const r = await api<typeof result>("/platform/tenants", {
        method: "POST",
        body: {
          name: f.name, legalName: f.legalName, gstin: f.gstin, contactPhone: f.contactPhone, city: f.city, state: f.state,
          admin: { fullName: f.adminName, email: f.adminEmail },
          subscription: toSubscriptionBody(sub),
        },
      });
      setResult(r);
      onCreated();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={close} title={result ? "Client created" : "New client"} width="max-w-2xl">
      {result ? (
        <div className="space-y-4">
          <p className="text-sm text-ink-200"><b className="text-strong">{result.tenant.name}</b> has been created and its administrator invited.</p>
          <InviteResult invitation={result.invitation} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>Close</Button>
            <Link href={`/admin/clients/${result.tenant.id}`} className="inline-flex h-9 items-center rounded-lg bg-accent-500 px-3.5 text-sm font-medium text-white hover:bg-accent-600">Open client</Link>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {error && <Alert tone="critical">{error}</Alert>}
          <section>
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-ink-400">Company</h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Company name"><Input name="name" required minLength={2} maxLength={160} /></Field>
              <Field label="Legal name (optional)"><Input name="legalName" maxLength={200} /></Field>
              <Field label="GSTIN (optional)"><Input name="gstin" maxLength={15} className="uppercase" /></Field>
              <Field label="Phone (optional)"><Input name="contactPhone" maxLength={30} /></Field>
              <Field label="City (optional)"><Input name="city" maxLength={80} /></Field>
              <Field label="State (optional)"><Input name="state" maxLength={80} /></Field>
            </div>
          </section>
          <section>
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-ink-400">Client administrator</h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Full name"><Input name="adminName" required maxLength={120} /></Field>
              <Field label="Email" hint="They will receive an invitation to set a password."><Input name="adminEmail" type="email" required /></Field>
            </div>
          </section>
          <section>
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-ink-400">Subscription</h3>
            {plansData ? <SubscriptionFields plans={plansData.plans} value={sub} onChange={setSub} /> : <p className="text-sm text-ink-400">Loading plans…</p>}
          </section>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-ink-700 pt-4">
            <p className="min-w-0 flex-1 basis-56 text-xs text-ink-400">Next, you will be asked for a code from your authenticator app.</p>
            <Button type="button" variant="secondary" onClick={close}>Cancel</Button>
            <Button type="submit" disabled={busy || !plansData}>{busy ? "Creating…" : "Create client & send invitation"}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
