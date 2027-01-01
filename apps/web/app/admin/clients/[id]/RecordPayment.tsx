"use client";
import { useEffect, useState } from "react";
import { Banknote } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { date, humanize, money } from "@/lib/format";
import { Alert, Button, Field, Input, Modal, Select } from "@/components/ui";

type Quote = { kind: string; plan: { name: string }; totalPaise: number; subtotalPaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; creditPaise: number; discountPaise: number; periodStart: string; periodEnd: string };

/** Super Admin: record a payment received outside Razorpay (bank transfer, UPI to the company account, cheque). Issues the GST invoice. */
export function RecordPayment({ tenantId, plans, onDone }: { tenantId: string; plans: { code: string; name: string; is_custom: boolean }[]; onDone: () => Promise<unknown> | void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ planCode: "starter", billingCycle: "monthly", extraCameras: "0", couponCode: "", method: "bank_transfer", reference: "" });
  const [quote, setQuote] = useState<Quote | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuote(null); setErr(null);
    const q = new URLSearchParams({ planCode: f.planCode, billingCycle: f.billingCycle, extraCameras: f.extraCameras || "0" });
    if (f.couponCode) q.set("coupon", f.couponCode);
    const ctl = new AbortController();
    api<Quote>(`/platform/billing/tenants/${tenantId}/quote?${q}`, { signal: ctl.signal }).then(setQuote).catch((e) => { if (!ctl.signal.aborted) setErr(errorMessage(e)); });
    return () => ctl.abort();
  }, [open, tenantId, f.planCode, f.billingCycle, f.extraCameras, f.couponCode]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quote) return;
    setBusy(true); setErr(null);
    try {
      await api(`/platform/billing/tenants/${tenantId}/manual-payment`, { method: "POST", body: { ...f, extraCameras: Number(f.extraCameras) || 0, couponCode: f.couponCode || undefined, amountPaise: quote.totalPaise } });
      setOpen(false); setF({ ...f, reference: "" }); await onDone();
    } catch (e2) { setErr(errorMessage(e2)); } finally { setBusy(false); }
  };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><Banknote className="size-4" /> Record payment</Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Record a payment received" width="max-w-xl">
        <form className="space-y-4" onSubmit={submit}>
          <p className="text-sm text-ink-300">For money received outside Razorpay. The plan is applied the same way as an online payment and a GST invoice is issued for the amount below.</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Plan"><Select value={f.planCode} onChange={set("planCode")}>{plans.filter((p) => !p.is_custom).map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</Select></Field>
            <Field label="Billing cycle"><Select value={f.billingCycle} onChange={set("billingCycle")}><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="yearly">Yearly</option></Select></Field>
            <Field label="Extra cameras"><Input type="number" min={0} value={f.extraCameras} onChange={set("extraCameras")} /></Field>
            <Field label="Coupon"><Input value={f.couponCode} onChange={(e) => setF({ ...f, couponCode: e.target.value.toUpperCase() })} placeholder="Optional" /></Field>
            <Field label="Received by"><Select value={f.method} onChange={set("method")}>{["bank_transfer", "upi", "cheque", "cash", "other"].map((m) => <option key={m} value={m}>{humanize(m)}</option>)}</Select></Field>
            <Field label="Reference (UTR / cheque no.)"><Input value={f.reference} onChange={set("reference")} minLength={3} maxLength={120} required /></Field>
          </div>
          {err && <Alert tone="critical">{err}</Alert>}
          {quote && (
            <div className="rounded-lg border border-ink-700 bg-ink-900 p-3 text-sm">
              <div className="flex justify-between"><span>{humanize(quote.kind)}: {quote.plan.name}</span><span className="tabular-nums">{money(quote.subtotalPaise)} + GST {money(quote.cgstPaise + quote.sgstPaise + quote.igstPaise)}</span></div>
              <div className="mt-1 flex justify-between font-semibold text-strong"><span>Amount that must have been received</span><span className="tabular-nums">{money(quote.totalPaise)}</span></div>
              <div className="mt-1 text-xs text-ink-400">Period {date(quote.periodStart)} – {date(quote.periodEnd)}{quote.creditPaise ? ` · credit ${money(quote.creditPaise)}` : ""}{quote.discountPaise ? ` · discount ${money(quote.discountPaise)}` : ""}</div>
            </div>
          )}
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button disabled={busy || !quote}>Record {quote ? money(quote.totalPaise) : "payment"}</Button></div>
        </form>
      </Modal>
    </>
  );
}
