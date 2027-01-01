"use client";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { date, rupees } from "@/lib/format";
import { renewedUntil, type Cycle } from "@/lib/renewal";
import { Alert, Button, Field, Input, Modal, Select, Spinner } from "@/components/ui";
import type { Plan } from "./CreateClientModal";

type Current = { plan_name: string; plan_code: string; effective_status: string; billing_cycle: string; camera_limit: number; extra_cameras: number; price_paise: number; current_period_end: string; notes: string | null };
const CYCLES: [Cycle, string][] = [["monthly", "1 month"], ["quarterly", "3 months"], ["yearly", "1 year"]];
const ENDED = ["expired", "past_due", "suspended", "cancelled", "inactive"];

/** Super Admin: same plan and camera limit for another period. Works for ended plans, trials and running plans. */
export function RenewPlan({ tenantId, name, status, onDone }: { tenantId: string; name: string; status: string | null; onDone: () => Promise<unknown> | void }) {
  const [open, setOpen] = useState(false);
  const [cur, setCur] = useState<Current | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [cycle, setCycle] = useState<Cycle>("monthly");
  const [price, setPrice] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** The agreed price stays when the period is the same; otherwise the plan's list price. */
  const priceFor = (c: Cycle, s: Current, p: Plan | null) => {
    const paise = s.effective_status !== "trialing" && s.billing_cycle === c ? s.price_paise : p?.[`price_${c}_paise`] ?? null;
    return paise === null ? "" : String(paise / 100);
  };
  const start = async () => {
    setOpen(true); setErr(null); setCur(null);
    try {
      const [d, p] = await Promise.all([api<{ subscription: Current | null }>(`/platform/tenants/${tenantId}`), api<{ plans: Plan[] }>("/platform/plans")]);
      if (!d.subscription) return setErr("This client has no plan yet. Open the client and use Assign plan.");
      const s = d.subscription, own = p.plans.find((x) => x.code === s.plan_code) ?? null;
      const c = CYCLES.find(([k]) => k === s.billing_cycle)?.[0] ?? "monthly";
      setPlan(own); setCycle(c); setPrice(priceFor(c, s, own)); setCur(s);
    } catch (e) { setErr(errorMessage(e)); }
  };
  const until = cur && renewedUntil(cur.current_period_end, cycle);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cur || !until) return;
    setBusy(true); setErr(null);
    try {
      await api(`/platform/tenants/${tenantId}/subscription`, { method: "PUT", body: {
        planCode: cur.plan_code, billingCycle: cycle, mode: "active", cameraLimit: cur.camera_limit, extraCameras: cur.extra_cameras,
        pricePaise: Math.round(Number(price) * 100), periodEnd: until.toISOString(), ...(cur.notes ? { notes: cur.notes } : {}) } });
      setOpen(false); await onDone();
    } catch (e2) { setErr(errorMessage(e2)); } finally { setBusy(false); }
  };

  return (
    <>
      <Button variant={status && ENDED.includes(status) ? "primary" : "secondary"} onClick={() => void start()} aria-label={`Renew ${name}`}><RefreshCw className="size-4" /> Renew</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={`Renew ${name}`}>
        {!cur ? (err ? <Alert tone="critical">{err}</Alert> : <Spinner />) : (
          <form className="space-y-4" onSubmit={save}>
            <p className="text-sm text-ink-200">{cur.plan_name}, {cur.camera_limit + cur.extra_cameras} cameras. {new Date(cur.current_period_end) > new Date() ? `Runs until ${date(cur.current_period_end)}; the days left are kept.` : `Ended on ${date(cur.current_period_end)}.`}</p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Renew for"><Select value={cycle} onChange={(e) => { const c = e.target.value as Cycle; setCycle(c); setPrice(priceFor(c, cur, plan)); }}>{CYCLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
              <Field label="Price for this period (₹, excl. GST)" hint={price === "" ? "No set price for this period. Enter the agreed price." : "Enter 0 for no charge, for example your own kitchen."}><Input type="number" min={0} max={10000000} step="0.01" required value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
            </div>
            <Alert tone="neutral">Active until <strong>{date(until!.toISOString())}</strong>{price !== "" && <> at {Number(price) ? rupees(Math.round(Number(price) * 100)) : "no charge"}</>}. This does not record a payment or make an invoice. If you received money, use Record payment on the client&apos;s page instead.</Alert>
            {err && <Alert tone="critical">{err}</Alert>}
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button disabled={busy}>{busy ? "Renewing…" : "Renew now"}</Button></div>
          </form>
        )}
      </Modal>
    </>
  );
}
