"use client";
import { CreditCard } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { dateTime, rupees } from "@/lib/format";
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";

type P = { id: string; tenant_name: string; provider: string; amount_paise: number; status: string; method: string | null; captured_at: string | null; created_at: string };

export default function PaymentsPage() {
  const { data, error } = useApi<{ payments: P[] }>("/platform/payments");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  return (
    <>
      <PageHeader title="Payments" description="All payment records across clients." />
      <div className="mb-4"><Alert tone="neutral">Razorpay checkout, webhook verification, invoices and reconciliation are scheduled for Phase 5. Until then no online payments are collected, and subscriptions are assigned manually on each client&apos;s page.</Alert></div>
      <Card>
        {data.payments.length === 0 ? <EmptyState icon={<CreditCard className="size-6" />} title="No payments recorded yet" /> : (
          <Table>
            <thead><tr><Th>Date</Th><Th>Client</Th><Th>Provider</Th><Th>Method</Th><Th className="text-right">Amount</Th><Th>Status</Th></tr></thead>
            <tbody>{data.payments.map((p) => (
              <tr key={p.id}><Td>{dateTime(p.captured_at ?? p.created_at)}</Td><Td>{p.tenant_name}</Td><Td>{p.provider}</Td><Td>{p.method ?? "—"}</Td>
                <Td className="text-right tabular-nums">{rupees(p.amount_paise)}</Td><Td><Badge tone={p.status === "captured" ? "good" : p.status === "failed" ? "critical" : "neutral"}>{p.status}</Badge></Td></tr>
            ))}</tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
