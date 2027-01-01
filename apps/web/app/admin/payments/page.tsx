"use client";
import Link from "next/link";
import { useState } from "react";
import { CreditCard } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { dateTime, humanize, money } from "@/lib/format";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";

type P = { id: string; tenant_id: string; tenant_name: string; provider: string; provider_payment_id: string | null; amount_paise: number; refunded_paise: number;
  status: string; method: string | null; reference: string | null; failure_reason: string | null; invoice_id: string | null; captured_at: string | null; created_at: string };

const tone = (s: string) => (s === "captured" ? "good" : s === "failed" ? "critical" : s.includes("refunded") ? "warning" : "neutral") as "good" | "critical" | "warning" | "neutral";

export default function PaymentsPage() {
  const { data, error, reload } = useApi<{ payments: P[] }>("/platform/payments");
  const [refund, setRefund] = useState<P | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;

  const openRefund = (p: P) => { setRefund(p); setAmount(String((p.amount_paise - p.refunded_paise) / 100)); setReason(""); setErr(null); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (!refund) return;
    setBusy(true); setErr(null);
    try {
      const r = await api<{ status: string }>(`/platform/billing/payments/${refund.id}/refund`, { method: "POST", body: { amountPaise: Math.round(Number(amount) * 100), reason } });
      setMsg(`Refund ${r.status === "processed" ? "processed" : "requested (Razorpay will confirm it)"} for ${refund.tenant_name}. Issue a GST credit note for it from your accounts.`);
      setRefund(null); await reload();
    } catch (e2) { setErr(errorMessage(e2)); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Payments" description="Every payment from every client, online or recorded by hand." />
      {msg && <div className="mb-4"><Alert tone="good">{msg}</Alert></div>}
      <Card>
        {data.payments.length === 0 ? <EmptyState icon={<CreditCard className="size-6" />} title="No payments recorded yet" /> : (
          <Table stack>
            <thead><tr><Th>Date</Th><Th>Client</Th><Th>Via</Th><Th className="text-right">Amount</Th><Th>Status</Th><Th>Invoice</Th><Th /></tr></thead>
            <tbody>{data.payments.map((p) => (
              <tr key={p.id}>
                <Td className="whitespace-nowrap text-xs">{dateTime(p.captured_at ?? p.created_at)}</Td>
                <Td label="Client"><Link className="hover:underline" href={`/admin/clients/${p.tenant_id}`}>{p.tenant_name}</Link></Td>
                <Td label="Via" className="text-xs">{p.provider === "razorpay" ? <>Razorpay{p.method ? ` · ${humanize(p.method)}` : ""}<div className="font-mono text-ink-400">{p.provider_payment_id}</div></> : <>{humanize(p.method ?? "manual")}{p.reference && <div className="text-ink-400">Ref. {p.reference}</div>}</>}</Td>
                <Td label="Amount" className="text-right tabular-nums">{money(p.amount_paise)}{p.refunded_paise > 0 && <div className="text-xs text-ink-400">refunded {money(p.refunded_paise)}</div>}</Td>
                <Td label="Status"><Badge tone={tone(p.status)}>{humanize(p.status)}</Badge>{p.failure_reason && <div className="mt-0.5 max-w-xs text-xs text-ink-400">{p.failure_reason}</div>}</Td>
                <Td label="Invoice">{p.invoice_id ? <Link className="text-xs text-accent-300 hover:underline" href={`/admin/billing/invoices/${p.invoice_id}`}>View</Link> : "—"}</Td>
                <Td>{p.provider === "razorpay" && ["captured", "partially_refunded"].includes(p.status) && p.amount_paise > p.refunded_paise && <Button variant="ghost" onClick={() => openRefund(p)}>Refund</Button>}</Td>
              </tr>
            ))}</tbody>
          </Table>
        )}
      </Card>
      <Modal open={!!refund} onClose={() => setRefund(null)} title="Refund payment">
        {refund && (
          <form className="space-y-4" onSubmit={submit}>
            <p className="text-sm text-ink-300">Refunds go back to the customer through Razorpay. The subscription is not changed; adjust it on the client&apos;s page if needed. A GST credit note is not created automatically.</p>
            <Field label={`Amount (₹, up to ${money(refund.amount_paise - refund.refunded_paise)})`}><Input type="number" step="0.01" min={1} max={(refund.amount_paise - refund.refunded_paise) / 100} value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
            <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={200} required /></Field>
            {err && <Alert tone="critical">{err}</Alert>}
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setRefund(null)}>Cancel</Button><Button variant="danger" disabled={busy}>Refund {amount ? money(Math.round(Number(amount) * 100)) : ""}</Button></div>
          </form>
        )}
      </Modal>
    </>
  );
}
