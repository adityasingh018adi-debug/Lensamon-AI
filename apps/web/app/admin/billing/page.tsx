"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { date, dateTime, humanize, money } from "@/lib/format";
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, PageHeader, Select, Spinner, Stat, Table, Td, Th, cx } from "@/components/ui";

type Overview = {
  online: { available: boolean; reason: string | null; keyId: string | null; mode: "test" | "live" | null; profileProblems: string[]; webhookSecretSet: boolean };
  orders: { open: number; paid_30d: number; paid_30d_paise: number }; webhooks: { total_7d: number; unprocessed: number }; refundsDue: number;
};
type Profile = { legal_name: string | null; gstin: string | null; address: string | null; state_code: string | null; email: string | null; phone: string | null; sac_code: string | null; invoice_prefix: string; gst_rate_bp: number };
type Coupon = { id: string; code: string; description: string | null; discount_type: "percent" | "fixed"; discount_value: number; valid_from: string | null; valid_until: string | null; max_redemptions: number | null; redemptions: number; applicable_plans: string[]; once_per_tenant: boolean; is_active: boolean };
type Order = { id: string; tenant_id: string; tenant_name: string; kind: string; status: string; plan_name: string; billing_cycle: string; total_paise: number; provider: string; provider_order_id: string | null; failure_reason: string | null; created_at: string; paid_at: string | null };
type Inv = { id: string; invoice_number: string; tenant_name: string; buyer_gstin: string | null; total_paise: number; cgst_paise: number; sgst_paise: number; igst_paise: number; issued_at: string | null; status: string };
type Hook = { id: string; event_id: string; event_type: string; received_at: string; processed_at: string | null; processing_error: string | null };

const TABS = [["setup", "Set-up"], ["orders", "Orders"], ["invoices", "Invoices"], ["coupons", "Coupons"], ["webhooks", "Webhooks"]] as const;
type Tab = (typeof TABS)[number][0];

export default function BillingAdminPage() {
  const ov = useApi<Overview>("/platform/billing/overview");
  const [tab, setTab] = useState<Tab>("setup");
  if (ov.error) return <Alert tone="critical">{ov.error}</Alert>;
  if (!ov.data) return <Spinner />;
  const o = ov.data;
  return (
    <>
      <PageHeader title="Invoices and set-up" description="Your company details, GST invoices, coupons and online payment." />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Online payment" value={o.online.available ? (o.online.mode === "live" ? "Live" : "Test mode") : "Off"} tone={o.online.available ? "good" : "warning"}
          sub={o.online.available ? `Key ${o.online.keyId}` : "Not collecting payments"} />
        <Stat label="Paid orders (30 days)" value={o.orders.paid_30d} sub={`${money(o.orders.paid_30d_paise)} incl. GST`} />
        <Stat label="Open checkouts" value={o.orders.open} sub="Awaiting payment" />
        <Stat label="Webhooks (7 days)" value={o.webhooks.total_7d} sub={o.webhooks.unprocessed ? `${o.webhooks.unprocessed} not processed` : "All processed"} tone={o.webhooks.unprocessed ? "warning" : undefined} />
      </div>
      {!o.online.available && (
        <div className="mb-4"><Alert tone="warning">
          {o.online.reason}{" "}
          {!o.online.keyId && "Set RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET on the API and worker, and point a Razorpay webhook at /api/webhooks/razorpay. "}
          {o.online.profileProblems.length > 0 && `Missing invoice details: ${o.online.profileProblems.join(", ")}.`}
          {" "}Until then, record bank transfers from each client&apos;s page.
        </Alert></div>
      )}
      {o.refundsDue > 0 && <div className="mb-4"><Alert tone="critical">{o.refundsDue} duplicate payment{o.refundsDue > 1 ? "s" : ""} for already-paid orders need a refund. See Payments.</Alert></div>}

      <div className="lm-tabs mb-4 flex gap-1 overflow-x-auto border-b border-ink-700" role="tablist">
        {TABS.map(([v, l]) => (
          <button key={v} role="tab" aria-selected={tab === v} onClick={() => setTab(v)}
            className={cx("shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm", tab === v ? "border-accent-500 text-strong" : "border-transparent text-ink-300 hover:text-strong")}>{l}</button>
        ))}
      </div>
      {tab === "setup" && <SellerProfile onSaved={ov.reload} />}
      {tab === "orders" && <Orders />}
      {tab === "invoices" && <Invoices />}
      {tab === "coupons" && <Coupons />}
      {tab === "webhooks" && <Webhooks />}
    </>
  );
}

function SellerProfile({ onSaved }: { onSaved: () => Promise<unknown> | void }) {
  const { data, error } = useApi<{ profile: Profile; problems: string[]; states: Record<string, string> }>("/platform/billing/profile");
  const [f, setF] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ tone: "good" | "critical" | "warning"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!data) return;
    const p = data.profile;
    setF({ legalName: p.legal_name ?? "", gstin: p.gstin ?? "", address: p.address ?? "", stateCode: p.state_code ?? "", email: p.email ?? "", phone: p.phone ?? "",
      sacCode: p.sac_code ?? "", invoicePrefix: p.invoice_prefix, gstRate: String(p.gst_rate_bp / 100) });
  }, [data]);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data || !f.invoicePrefix) return <Spinner />;
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      const { gstRate, ...rest } = f;
      const r = await api<{ problems: string[] }>("/platform/billing/profile", { method: "PUT", body: { ...rest, gstRateBp: Math.round(Number(gstRate) * 100) } });
      setMsg(r.problems.length ? { tone: "warning", text: `Saved, but still missing: ${r.problems.join(", ")}.` } : { tone: "good", text: "Saved. New invoices will use these details." });
      await onSaved();
    } catch (err) { setMsg({ tone: "critical", text: errorMessage(err) }); } finally { setBusy(false); }
  };
  return (
    <Card className="max-w-3xl">
      <CardHeader title="Seller details on invoices" description="Copied onto each invoice when it is issued, so later edits never change past invoices. Confirm the SAC code and GST rate with your accountant." />
      <form className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2" onSubmit={save}>
        {msg && <div className="sm:col-span-2"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
        <Field label="Legal name"><Input value={f.legalName} onChange={set("legalName")} maxLength={160} required /></Field>
        <Field label="GSTIN" hint="Leave empty if not GST-registered: then no GST is charged."><Input value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase() })} maxLength={15} /></Field>
        <div className="sm:col-span-2"><Field label="Registered address"><Input value={f.address} onChange={set("address")} maxLength={400} required /></Field></div>
        <Field label="State"><Select value={f.stateCode} onChange={set("stateCode")} required><option value="">Select</option>
          {Object.entries(data.states).sort((a, b) => a[1].localeCompare(b[1])).map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}</Select></Field>
        <Field label="SAC code"><Input value={f.sacCode} onChange={set("sacCode")} maxLength={8} inputMode="numeric" /></Field>
        <Field label="Billing email"><Input type="email" value={f.email} onChange={set("email")} /></Field>
        <Field label="Phone"><Input value={f.phone} onChange={set("phone")} maxLength={30} /></Field>
        <Field label="Invoice number prefix" hint="1–6 letters/digits, e.g. LM → LM2627-00001"><Input value={f.invoicePrefix} onChange={(e) => setF({ ...f, invoicePrefix: e.target.value.toUpperCase() })} maxLength={6} required /></Field>
        <Field label="GST rate (%)"><Input type="number" step="0.01" min={0} max={28} value={f.gstRate} onChange={set("gstRate")} required /></Field>
        <div className="sm:col-span-2"><Button disabled={busy}>Save seller details</Button></div>
      </form>
    </Card>
  );
}

const orderTone = (s: string) => (s === "paid" ? "good" : s === "failed" ? "critical" : s === "created" ? "warning" : "neutral") as "good" | "critical" | "warning" | "neutral";

function Orders() {
  const { data, error } = useApi<{ orders: Order[] }>("/platform/billing/orders");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  return (
    <Card>{data.orders.length === 0 ? <EmptyState title="No orders yet" /> : (
      <Table stack><thead><tr><Th>Created</Th><Th>Client</Th><Th>Order</Th><Th>Provider</Th><Th className="text-right">Total</Th><Th>Status</Th></tr></thead>
        <tbody>{data.orders.map((o) => (
          <tr key={o.id}><Td className="whitespace-nowrap text-xs">{dateTime(o.created_at)}</Td><Td label="Client"><Link className="hover:underline" href={`/admin/clients/${o.tenant_id}`}>{o.tenant_name}</Link></Td>
            <Td label="Order" className="text-xs">{humanize(o.kind)}: {o.plan_name}, {o.billing_cycle}</Td>
            <Td label="Provider" className="text-xs">{o.provider === "razorpay" ? <span className="font-mono">{o.provider_order_id ?? "—"}</span> : "Manual"}</Td>
            <Td label="Total" className="text-right tabular-nums">{money(o.total_paise)}</Td>
            <Td label="Status"><Badge tone={orderTone(o.status)}>{humanize(o.status)}</Badge>{o.failure_reason && <div className="mt-0.5 text-xs text-ink-400">{o.failure_reason}</div>}</Td></tr>
        ))}</tbody></Table>
    )}</Card>
  );
}

function Invoices() {
  const { data, error } = useApi<{ invoices: Inv[] }>("/platform/billing/invoices");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  return (
    <Card>{data.invoices.length === 0 ? <EmptyState title="No invoices yet">Invoices are issued automatically when a payment is received.</EmptyState> : (
      <Table stack><thead><tr><Th>Number</Th><Th>Date</Th><Th>Client</Th><Th>GSTIN</Th><Th className="text-right">GST</Th><Th className="text-right">Total</Th></tr></thead>
        <tbody>{data.invoices.map((i) => (
          <tr key={i.id}><Td><Link className="font-mono text-accent-300 hover:underline" href={`/admin/billing/invoices/${i.id}`}>{i.invoice_number}</Link></Td><Td label="Date">{date(i.issued_at)}</Td>
            <Td label="Client">{i.tenant_name}</Td><Td label="GSTIN" className="font-mono text-xs">{i.buyer_gstin ?? "—"}</Td>
            <Td label="GST" className="text-right tabular-nums text-xs">{money(i.cgst_paise + i.sgst_paise + i.igst_paise)}{i.igst_paise ? " IGST" : " C+S"}</Td>
            <Td label="Total" className="text-right tabular-nums">{money(i.total_paise)}</Td></tr>
        ))}</tbody></Table>
    )}</Card>
  );
}

function Coupons() {
  const { data, error, reload } = useApi<{ coupons: Coupon[] }>("/platform/billing/coupons");
  const [f, setF] = useState({ code: "", description: "", discountType: "percent", discountValue: "10", maxRedemptions: "", validUntil: "", oncePerTenant: true });
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const create = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      const value = f.discountType === "percent" ? Number(f.discountValue) : Math.round(Number(f.discountValue) * 100);
      await api("/platform/billing/coupons", { method: "POST", body: {
        code: f.code, description: f.description, discountType: f.discountType, discountValue: value, oncePerTenant: f.oncePerTenant,
        maxRedemptions: f.maxRedemptions ? Number(f.maxRedemptions) : null, validUntil: f.validUntil ? new Date(`${f.validUntil}T23:59:59+05:30`).toISOString() : null } });
      setMsg({ tone: "good", text: `Coupon ${f.code} created.` }); setF({ ...f, code: "", description: "" }); await reload();
    } catch (err) { setMsg({ tone: "critical", text: errorMessage(err) }); } finally { setBusy(false); }
  };
  const toggle = async (k: Coupon) => { try { await api(`/platform/billing/coupons/${k.id}`, { method: "PATCH", body: { isActive: !k.is_active } }); await reload(); } catch (err) { setMsg({ tone: "critical", text: errorMessage(err) }); } };
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <Card className="self-start">
        <CardHeader title="New coupon" description="Discounts apply before GST." />
        <form className="space-y-3 p-5" onSubmit={create}>
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          <Field label="Code"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} maxLength={40} required /></Field>
          <Field label="Description"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={200} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Type"><Select value={f.discountType} onChange={(e) => setF({ ...f, discountType: e.target.value })}><option value="percent">Percent</option><option value="fixed">Fixed (₹)</option></Select></Field>
            <Field label={f.discountType === "percent" ? "Percent" : "Rupees"}><Input type="number" min={1} max={f.discountType === "percent" ? 100 : undefined} value={f.discountValue} onChange={(e) => setF({ ...f, discountValue: e.target.value })} required /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Max uses"><Input type="number" min={1} value={f.maxRedemptions} onChange={(e) => setF({ ...f, maxRedemptions: e.target.value })} placeholder="No limit" /></Field>
            <Field label="Valid until"><Input type="date" value={f.validUntil} onChange={(e) => setF({ ...f, validUntil: e.target.value })} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm text-ink-200"><input type="checkbox" checked={f.oncePerTenant} onChange={(e) => setF({ ...f, oncePerTenant: e.target.checked })} /> Once per client</label>
          <Button disabled={busy}>Create coupon</Button>
        </form>
      </Card>
      <Card className="lg:col-span-2">{data.coupons.length === 0 ? <EmptyState title="No coupons" /> : (
        <Table stack><thead><tr><Th>Code</Th><Th>Discount</Th><Th>Used</Th><Th>Valid until</Th><Th>Status</Th><Th /></tr></thead>
          <tbody>{data.coupons.map((k) => (
            <tr key={k.id}><Td><span className="font-mono">{k.code}</span>{k.description && <div className="text-xs text-ink-400">{k.description}</div>}</Td>
              <Td label="Discount">{k.discount_type === "percent" ? `${k.discount_value}%` : money(k.discount_value)}</Td>
              <Td label="Used" className="tabular-nums">{k.redemptions}{k.max_redemptions ? ` / ${k.max_redemptions}` : ""}</Td><Td label="Valid until">{date(k.valid_until)}</Td>
              <Td label="Status"><Badge tone={k.is_active ? "good" : "neutral"}>{k.is_active ? "Active" : "Off"}</Badge></Td>
              <Td><Button variant="ghost" onClick={() => toggle(k)}>{k.is_active ? "Turn off" : "Turn on"}</Button></Td></tr>
          ))}</tbody></Table>
      )}</Card>
    </div>
  );
}

function Webhooks() {
  const { data, error } = useApi<{ events: Hook[] }>("/platform/billing/webhooks");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  return (
    <Card>
      <CardHeader title="Razorpay webhook events" description="Only events with a valid signature are stored. Each event id is processed once; failures are retried by Razorpay." />
      {data.events.length === 0 ? <EmptyState title="No webhook events received" /> : (
        <Table stack><thead><tr><Th>Received</Th><Th>Event</Th><Th>Event id</Th><Th>Result</Th></tr></thead>
          <tbody>{data.events.map((e) => (
            <tr key={e.id}><Td className="whitespace-nowrap text-xs">{dateTime(e.received_at)}</Td><Td label="Event" className="font-mono text-xs">{e.event_type}</Td><Td label="Event id" className="font-mono text-xs">{e.event_id}</Td>
              <Td label="Result">{e.processed_at ? <Badge tone="good">Processed</Badge> : <Badge tone="critical">Failed</Badge>}{e.processing_error && <div className="mt-0.5 text-xs text-ink-400">{e.processing_error}</div>}</Td></tr>
          ))}</tbody></Table>
      )}
    </Card>
  );
}
