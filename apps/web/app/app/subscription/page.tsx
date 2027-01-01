"use client";
import { bestPlan } from "@/lib/plan-math";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CreditCard, FileText } from "lucide-react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { date, humanize, money, rupees } from "@/lib/format";
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, PageHeader, Select, Spinner, SubscriptionBadge, Table, Td, Th, cx } from "@/components/ui";
import { PlanFeature } from "@/components/PlanFeature";

type Cycle = "monthly" | "quarterly" | "yearly";
type Plan = { id: string; code: string; name: string; description: string | null; camera_limit: number | null; price_monthly_paise: number | null;
  price_quarterly_paise: number | null; price_yearly_paise: number | null; extra_camera_monthly_paise: number | null; features: string[]; is_custom: boolean };
type Current = { id: string; plan_id: string; plan_name: string; plan_code: string; status: string; stored_status: string; billing_cycle: string;
  camera_limit: number; extra_cameras: number; total_camera_limit: number; price_paise: number; trial_ends_at: string | null;
  current_period_start: string; current_period_end: string; grace_period_ends_at: string | null; cancel_at_period_end: boolean;
  scheduled_change: null | { plan_name: string; billing_cycle: string; camera_limit: number; extra_cameras: number; price_paise: number; effective_at: string };
  features: string[] };
type Billing = {
  current: Current | null; plans: Plan[]; camerasInUse: number;
  invoices: { id: string; invoice_number: string; status: string; total_paise: number; period_start: string | null; period_end: string | null; issued_at: string | null }[];
  payments: { id: string; provider: string; amount_paise: number; refunded_paise: number; status: string; method: string | null; failure_reason: string | null; reference: string | null; captured_at: string | null; created_at: string }[];
  details: { name: string; legal_name: string | null; gstin: string | null; address_line: string | null; city: string | null; state: string | null; pincode: string | null };
  online: { available: boolean; reason: string | null; mode: "test" | "live" | null };
  gracePeriodDays: number; states: Record<string, string>;
};
type Quote = { kind: "purchase" | "renewal" | "upgrade"; plan: { name: string }; billingCycle: Cycle; cameraLimit: number; extraCameras: number;
  planPricePaise: number; extrasPricePaise: number; creditPaise: number; coupon: { code: string } | null; discountPaise: number; subtotalPaise: number;
  cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number; gstRateBp: number; periodStart: string; periodEnd: string };

const CYCLES: [Cycle, string][] = [["monthly", "Monthly"], ["quarterly", "Quarterly"], ["yearly", "Yearly"]];
const priceFor = (p: Plan, c: Cycle) => ({ monthly: p.price_monthly_paise, quarterly: p.price_quarterly_paise, yearly: p.price_yearly_paise }[c]);
const KIND_TEXT = { purchase: "New subscription", renewal: "Renewal", upgrade: "Upgrade" };
const newKey = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

declare global { interface Window { Razorpay?: new (o: Record<string, unknown>) => { open: () => void; on: (e: string, f: (r: { error?: { description?: string } }) => void) => void } } }
function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Could not load Razorpay Checkout. Check your connection and try again."));
    document.body.appendChild(s);
  });
}

export default function SubscriptionPage() {
  const { data, error, reload } = useApi<Billing>("/tenant/billing");
  const [cycle, setCycle] = useState<Cycle>("monthly");
  const [planCode, setPlanCode] = useState<string | null>(null);
  const [extra, setExtra] = useState(0);
  const [wanted, setWanted] = useState<number | null>(null);
  const [coupon, setCoupon] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteErr, setQuoteErr] = useState<{ code: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "good" | "critical" | "warning"; text: string } | null>(null);
  const idem = useRef(newKey());

  useEffect(() => {
    if (!data?.current) return;
    if (["monthly", "quarterly", "yearly"].includes(data.current.billing_cycle)) setCycle(data.current.billing_cycle as Cycle);
  }, [data?.current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = useMemo(() => data?.plans.find((p) => p.code === planCode) ?? null, [data, planCode]);

  const fetchQuote = useCallback(async () => {
    setQuote(null); setQuoteErr(null);
    if (!selected) return;
    idem.current = newKey(); // a new choice is a new checkout
    const q = new URLSearchParams({ planCode: selected.code, billingCycle: cycle, extraCameras: String(extra) });
    if (appliedCoupon) q.set("coupon", appliedCoupon);
    try { setQuote(await api<Quote>(`/tenant/billing/quote?${q}`)); }
    catch (e) { setQuoteErr({ code: e instanceof ApiError ? e.code : "error", message: errorMessage(e) }); }
  }, [selected, cycle, extra, appliedCoupon]);
  useEffect(() => { void fetchQuote(); }, [fetchQuote]);

  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const need = wanted ?? Math.max(1, data.camerasInUse);
  const fit = bestPlan(data.plans, need, cycle);
  const c = data.current;
  const paidLive = !!c && c.stored_status !== "trialing" && ["active", "past_due"].includes(c.status);

  const pay = async () => {
    if (!selected || !quote) return;
    setBusy(true); setMsg(null);
    try {
      await loadCheckout();
      const r = await api<{ orderId: string; checkout: Record<string, unknown> }>("/tenant/billing/checkout", {
        method: "POST", body: { planCode: selected.code, billingCycle: cycle, extraCameras: extra, couponCode: appliedCoupon || undefined, idempotencyKey: idem.current },
      });
      const rzp = new window.Razorpay!({
        ...r.checkout,
        theme: { color: "#cd340b" },
        handler: async (resp: { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string }) => {
          setMsg({ tone: "warning", text: "Confirming your payment…" });
          try {
            const v = await api<{ status: string; reason?: string }>(`/tenant/billing/orders/${r.orderId}/verify`, {
              method: "POST", body: { razorpayOrderId: resp.razorpay_order_id, razorpayPaymentId: resp.razorpay_payment_id, razorpaySignature: resp.razorpay_signature },
            });
            if (v.status === "paid") { setMsg({ tone: "good", text: "Payment received. Your subscription is updated and the invoice is below." }); setPlanCode(null); idem.current = newKey(); }
            else if (v.status === "failed") setMsg({ tone: "critical", text: v.reason ?? "The payment failed." });
            else setMsg({ tone: "warning", text: "Your payment is being processed. This page will show it once Razorpay confirms it." });
          } catch (e) {
            setMsg({ tone: "warning", text: `We could not confirm the payment right away (${errorMessage(e)}). If money was taken, it will be matched automatically within a few minutes.` });
          }
          await reload();
          setBusy(false);
        },
        modal: { ondismiss: () => setBusy(false) },
      });
      rzp.on("payment.failed", (resp) => setMsg({ tone: "critical", text: resp.error?.description ?? "The payment failed. You can try again." }));
      rzp.open();
    } catch (e) {
      setMsg({ tone: "critical", text: errorMessage(e) });
      setBusy(false);
    }
  };

  const schedule = async () => {
    if (!selected) return;
    setBusy(true); setMsg(null);
    try {
      await api("/tenant/billing/scheduled-change", { method: "POST", body: { planCode: selected.code, billingCycle: cycle, extraCameras: extra } });
      setMsg({ tone: "good", text: `Change scheduled for ${date(c?.current_period_end)}.` }); setPlanCode(null); await reload();
    } catch (e) { setMsg({ tone: "critical", text: errorMessage(e) }); } finally { setBusy(false); }
  };

  const simple = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ tone: "good", text: ok }); await reload(); } catch (e) { setMsg({ tone: "critical", text: errorMessage(e) }); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Subscription and billing" description="Plans are prepaid. Prices are shown before GST; GST is added at checkout."
        actions={data.online.mode === "test" ? <Badge tone="warning">Razorpay test mode: no real money is charged</Badge> : undefined} />
      {!data.online.available && <div className="mb-4"><Alert tone="neutral">{data.online.reason} To renew, upgrade or add cameras now, contact Lensmon AI and we will record your payment and update your plan.</Alert></div>}
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Current plan" />
          {c ? (
            <div className="p-5">
              <div className="flex flex-wrap items-center gap-3"><span className="text-xl font-semibold text-strong">{c.plan_name}</span><SubscriptionBadge status={c.status} /></div>
              <dl className="mt-5 grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
                {[["Billing", c.stored_status === "trialing" ? "Free trial" : humanize(c.billing_cycle)],
                  ["Price", c.stored_status === "trialing" ? "—" : `${rupees(c.price_paise)} + GST`],
                  [c.stored_status === "trialing" ? "Trial ends" : "Paid until", date(c.current_period_end)],
                  ["Cameras", `${data.camerasInUse} of ${c.total_camera_limit}`]].map(([k, v]) => (
                  <div key={k}><dt className="text-xs text-ink-400">{k}</dt><dd className="mt-1 text-ink-100">{v}</dd></div>
                ))}
              </dl>
              {c.status === "past_due" && <div className="mt-4"><Alert tone="warning">Your paid period ended on {date(c.current_period_end)}. Service continues until {date(c.grace_period_ends_at)}; renew before then to avoid suspension.</Alert></div>}
              {c.status === "suspended" && <div className="mt-4"><Alert tone="critical">Service is suspended because the subscription was not renewed. Your cameras, settings and history are kept. Choose a plan below to restore service.</Alert></div>}
              {c.status === "expired" && <div className="mt-4"><Alert tone="critical">Your subscription has ended. Choose a plan below to continue.</Alert></div>}
              {c.scheduled_change && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ink-600 bg-ink-900 px-4 py-3 text-sm">
                  <span>From {date(c.scheduled_change.effective_at)}: <b className="text-strong">{c.scheduled_change.plan_name}</b>, {humanize(c.scheduled_change.billing_cycle)}, {c.scheduled_change.camera_limit + c.scheduled_change.extra_cameras} cameras ({rupees(c.scheduled_change.price_paise)} + GST).</span>
                  <Button variant="ghost" disabled={busy} onClick={() => simple(() => api("/tenant/billing/scheduled-change", { method: "DELETE" }), "Scheduled change cancelled.")}>Cancel change</Button>
                </div>
              )}
              {paidLive && (
                <div className="mt-4 text-xs text-ink-400">
                  {c.cancel_at_period_end
                    ? <>Your subscription will end on {date(c.current_period_end)} with no grace period. <button className="text-accent-300 underline" disabled={busy} onClick={() => simple(() => api("/tenant/billing/cancel", { method: "POST", body: { cancelAtPeriodEnd: false } }), "Your subscription will continue.")}>Keep my subscription</button></>
                    : <>Plans do not renew automatically; we email a reminder before {date(c.current_period_end)}. <button className="text-ink-300 underline" disabled={busy} onClick={() => simple(() => api("/tenant/billing/cancel", { method: "POST", body: { cancelAtPeriodEnd: true } }), "Your subscription will end at the end of the paid period.")}>End at period end</button></>}
                </div>
              )}
              {c.features.length > 0 && <>
                <h3 className="mt-4 text-xs font-semibold uppercase tracking-wider text-ink-400">Included</h3>
                <ul className="mt-2 grid grid-cols-1 gap-1.5 text-sm text-ink-200 sm:grid-cols-2">{c.features.map((f) => <PlanFeature key={f} feature={f} iconClass="text-accent-400" />)}</ul>
              </>}
            </div>
          ) : <EmptyState title="No subscription yet">Choose a plan below.</EmptyState>}
        </Card>

        <BillingDetails data={data} onSaved={reload} />
      </div>

      <Card className="mt-4">
        <CardHeader title={paidLive ? "Renew or change plan" : "Choose a plan"} description={`Your next period starts ${paidLive ? `on ${date(c!.current_period_end)} for renewals, or today for upgrades (with credit for unused days)` : "today"}.`}
          action={<div className="flex rounded-lg border border-ink-600 p-0.5" role="group" aria-label="Billing cycle">{CYCLES.map(([v, l]) => (
            <button key={v} onClick={() => setCycle(v)} className={cx("rounded-md px-3 py-1 text-xs font-medium", cycle === v ? "bg-accent-500 text-white" : "text-ink-300 hover:text-strong")}>{l}</button>
          ))}</div>} />
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3 border-b border-ink-700 p-5">
          <Field label="Cameras you need" hint={`You use ${data.camerasInUse} now`}>
            <Input type="number" min={1} max={2000} className="w-32" value={need} onChange={(e) => setWanted(Math.max(1, Math.min(2000, Number(e.target.value) || 1)))} />
          </Field>
          <div className="min-w-0 flex-1 basis-56 pb-1 text-sm text-ink-200" aria-live="polite">
            {fit ? <><b className="text-strong">{fit.plan.name}</b>{fit.extra ? ` with ${fit.extra} extra camera${fit.extra > 1 ? "s" : ""}` : ""}: {rupees(fit.total)} / {cycle.replace("ly", "")} + GST<span className="block text-xs text-ink-400">Lowest price for {need} camera{need > 1 ? "s" : ""}</span></>
              : `No plan with a fixed price covers ${need} cameras. Contact us for a quote.`}
          </div>
          {fit && <Button variant="secondary" type="button" onClick={() => { setPlanCode(fit.plan.code); setExtra(fit.extra); }}>Choose this</Button>}
        </div>
        <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2 xl:grid-cols-4">
          {data.plans.map((p) => {
            const price = priceFor(p, cycle);
            const isCurrent = c?.plan_id === p.id;
            const disabled = p.is_custom || price === null;
            return (
              <button key={p.id} disabled={disabled} onClick={() => { setPlanCode(p.code); setExtra(isCurrent ? c!.extra_cameras : 0); }} aria-pressed={planCode === p.code}
                className={cx("rounded-xl border p-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                  planCode === p.code ? "border-accent-500 bg-accent-500/10" : "border-ink-700 bg-ink-900 hover:border-ink-500")}>
                <div className="flex items-center justify-between gap-2"><span className="font-semibold text-strong">{p.name}</span>{isCurrent && <Badge tone="accent">Current</Badge>}</div>
                <div className="mt-2 text-lg font-semibold text-strong">{p.is_custom ? "Custom" : price === null ? "—" : rupees(price)}<span className="text-xs font-normal text-ink-400">{p.is_custom ? "" : price === null ? ` not offered ${cycle}` : ` / ${cycle.replace("ly", "")} + GST`}</span></div>
                <div className="mt-1 text-xs text-ink-300">{p.camera_limit === null ? "Cameras by agreement" : `${p.camera_limit} cameras`}{p.extra_camera_monthly_paise ? ` · extra ${rupees(p.extra_camera_monthly_paise)}/camera/month` : ""}</div>
                {p.is_custom && <div className="mt-2 text-xs text-ink-400">Contact Lensmon AI sales.</div>}
              </button>
            );
          })}
        </div>

        {selected && (
          <div className="grid grid-cols-1 gap-4 border-t border-ink-700 p-5 lg:grid-cols-2">
            <div className="space-y-4">
              {selected.extra_camera_monthly_paise !== null && (
                <Field label="Extra cameras" hint={`${selected.camera_limit} included · you use ${data.camerasInUse}`}>
                  <Input type="number" min={0} max={1000} value={extra} onChange={(e) => setExtra(Math.max(0, Math.min(1000, Number(e.target.value) || 0)))} />
                </Field>
              )}
              <Field label="Coupon code">
                <div className="flex gap-2">
                  <Input value={coupon} onChange={(e) => setCoupon(e.target.value.toUpperCase())} placeholder="Optional" maxLength={40} />
                  <Button variant="secondary" type="button" onClick={() => setAppliedCoupon(coupon.trim())}>{appliedCoupon && appliedCoupon === coupon.trim() ? "Applied" : "Apply"}</Button>
                </div>
              </Field>
            </div>
            <div>
              {quoteErr ? (
                quoteErr.code === "change_at_period_end" ? (
                  <div className="space-y-3"><Alert tone="neutral">{quoteErr.message}</Alert><Button disabled={busy} onClick={schedule}>Schedule for {date(c?.current_period_end)}</Button></div>
                ) : <Alert tone={quoteErr.code === "billing_not_configured" ? "neutral" : "critical"}>{quoteErr.message}</Alert>
              ) : !quote ? <Spinner /> : (
                <div className="rounded-lg border border-ink-700 bg-ink-900 p-4 text-sm">
                  <div className="mb-2 flex items-center justify-between"><span className="font-medium text-strong">{KIND_TEXT[quote.kind]}: {quote.plan.name}, {humanize(quote.billingCycle)}</span></div>
                  <QuoteRow label={`${quote.plan.name} (${quote.cameraLimit} cameras)`} value={money(quote.planPricePaise)} />
                  {quote.extraCameras > 0 && <QuoteRow label={`${quote.extraCameras} extra camera${quote.extraCameras > 1 ? "s" : ""}`} value={money(quote.extrasPricePaise)} />}
                  {quote.creditPaise > 0 && <QuoteRow label="Credit for unused days of current plan" value={`− ${money(quote.creditPaise)}`} />}
                  {quote.discountPaise > 0 && <QuoteRow label={`Coupon ${quote.coupon?.code}`} value={`− ${money(quote.discountPaise)}`} />}
                  {quote.cgstPaise > 0 && <QuoteRow label={`CGST ${quote.gstRateBp / 200}%`} value={money(quote.cgstPaise)} />}
                  {quote.sgstPaise > 0 && <QuoteRow label={`SGST ${quote.gstRateBp / 200}%`} value={money(quote.sgstPaise)} />}
                  {quote.igstPaise > 0 && <QuoteRow label={`IGST ${quote.gstRateBp / 100}%`} value={money(quote.igstPaise)} />}
                  <div className="mt-2 flex justify-between border-t border-ink-700 pt-2 text-base font-semibold text-strong"><span>Total</span><span className="tabular-nums">{money(quote.totalPaise)}</span></div>
                  <p className="mt-2 text-xs text-ink-400">Covers {date(quote.periodStart)} to {date(quote.periodEnd)}.</p>
                  <Button className="mt-3 w-full" disabled={busy || !data.online.available} onClick={pay}><CreditCard className="size-4" /> Pay {money(quote.totalPaise)}</Button>
                  {!data.online.available && <p className="mt-2 text-xs text-ink-400">{data.online.reason}</p>}
                  {data.online.available && <p className="mt-2 text-xs text-ink-400">Payments are processed by Razorpay (UPI, cards, net banking). Lensmon AI never sees your card details.</p>}
                </div>
              )}
            </div>
          </div>
        )}
      </Card>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Invoices" description="GST invoices for your payments. Open one to print or save it as PDF." />
          {data.invoices.length === 0 ? <EmptyState icon={<FileText className="size-6" />} title="No invoices yet" /> : (
            <Table stack><thead><tr><Th>Number</Th><Th>Date</Th><Th>Period</Th><Th>Status</Th><Th className="text-right">Total</Th></tr></thead>
              <tbody>{data.invoices.map((i) => (
                <tr key={i.id}><Td label="Number"><Link className="font-mono text-accent-300 hover:underline" href={`/app/subscription/invoices/${i.id}`}>{i.invoice_number}</Link></Td><Td label="Date">{date(i.issued_at)}</Td>
                  <Td label="Period" className="text-xs">{i.period_start ? `${date(i.period_start)} – ${date(i.period_end)}` : "—"}</Td><Td label="Status">{humanize(i.status)}</Td><Td label="Total" className="text-right tabular-nums">{money(i.total_paise)}</Td></tr>
              ))}</tbody></Table>
          )}
        </Card>
        <Card className="self-start">
          <CardHeader title="Payments" />
          {data.payments.length === 0 ? <EmptyState icon={<CreditCard className="size-6" />} title="No payments yet" /> : (
            <ul className="divide-y divide-ink-700/60 text-sm">{data.payments.map((p) => (
              <li key={p.id} className="px-5 py-2.5">
                <div className="flex justify-between"><span>{date(p.captured_at ?? p.created_at)}</span><span className="tabular-nums">{money(p.amount_paise)}</span></div>
                <div className="mt-0.5 flex justify-between text-xs text-ink-400"><span>{p.provider === "razorpay" ? `Razorpay${p.method ? ` · ${humanize(p.method)}` : ""}` : humanize(p.method ?? "Manual")}</span>
                  <Badge tone={p.status === "captured" ? "good" : p.status === "failed" ? "critical" : "neutral"}>{humanize(p.status)}</Badge></div>
                {p.failure_reason && p.status === "failed" && <div className="mt-0.5 text-xs text-ink-400">{p.failure_reason}</div>}
              </li>
            ))}</ul>
          )}
        </Card>
      </div>
    </>
  );
}

function QuoteRow({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between py-0.5 text-ink-200"><span>{label}</span><span className="tabular-nums">{value}</span></div>;
}

function BillingDetails({ data, onSaved }: { data: Billing; onSaved: () => Promise<unknown> | void }) {
  const d = data.details;
  const [f, setF] = useState({ legalName: d.legal_name ?? "", gstin: d.gstin ?? "", addressLine: d.address_line ?? "", city: d.city ?? "", state: d.state ?? "", pincode: d.pincode ?? "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try { await api("/tenant/billing/details", { method: "PATCH", body: f }); setMsg({ tone: "good", text: "Saved. New invoices will use these details." }); await onSaved(); }
    catch (err) { setMsg({ tone: "critical", text: errorMessage(err) }); } finally { setBusy(false); }
  };
  return (
    <Card className="self-start">
      <CardHeader title="Billing details" description="Printed on your invoices. Add your GSTIN to claim input tax credit." />
      <form className="space-y-3 p-5" onSubmit={save}>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Field label="Legal name"><Input value={f.legalName} onChange={set("legalName")} placeholder={d.name} maxLength={200} /></Field>
        <Field label="GSTIN" hint="Leave empty if not registered."><Input value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase() })} maxLength={15} placeholder="15 characters" /></Field>
        <Field label="Address"><Input value={f.addressLine} onChange={set("addressLine")} maxLength={300} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="City"><Input value={f.city} onChange={set("city")} maxLength={80} /></Field>
          <Field label="PIN code"><Input value={f.pincode} onChange={set("pincode")} maxLength={12} /></Field>
        </div>
        <Field label="State" hint="Decides CGST + SGST or IGST when you have no GSTIN.">
          <Select value={f.state} onChange={set("state")}>
            <option value="">Select a state</option>
            {Object.values(data.states).sort().map((s) => <option key={s} value={s}>{s}</option>)}
            {f.state && !Object.values(data.states).includes(f.state) && <option value={f.state}>{f.state}</option>}
          </Select>
        </Field>
        <Button disabled={busy}>Save billing details</Button>
      </form>
    </Card>
  );
}
