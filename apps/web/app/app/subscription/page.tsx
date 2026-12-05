"use client";
import { Check, CreditCard } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { date, humanize, rupees } from "@/lib/format";
import { Alert, Card, CardHeader, EmptyState, PageHeader, Spinner, SubscriptionBadge, Table, Td, Th } from "@/components/ui";

type Sub = {
  current: null | { plan_name: string; status: string; billing_cycle: string; camera_limit: number; extra_cameras: number; total_camera_limit: number;
    price_paise: number; trial_ends_at: string | null; current_period_start: string; current_period_end: string; features: string[] };
  cameraCount: number;
  invoices: { id: string; invoice_number: string; status: string; total_paise: number; issued_at: string | null; paid_at: string | null }[];
  payments: { id: string; amount_paise: number; status: string; method: string | null; captured_at: string | null; created_at: string }[];
  onlinePaymentsAvailable: boolean;
};

export default function SubscriptionPage() {
  const { data, error } = useApi<Sub>("/tenant/subscription");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const c = data.current;
  return (
    <>
      <PageHeader title="Subscription & billing" />
      {!data.onlinePaymentsAvailable && (
        <div className="mb-5"><Alert tone="neutral">Online payment and plan changes from this page are coming soon. To upgrade, renew or add cameras, contact Lensmon AI and we&apos;ll update your plan.</Alert></div>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Current plan" />
          {c ? (
            <div className="p-5">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xl font-semibold text-white">{c.plan_name}</span><SubscriptionBadge status={c.status} />
              </div>
              <dl className="mt-5 grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
                {[["Billing", c.status === "trialing" ? "Free trial" : humanize(c.billing_cycle)], ["Price", c.status === "trialing" ? "—" : `${rupees(c.price_paise)} + GST`],
                  [c.status === "trialing" ? "Trial ends" : "Renews / ends", date(c.current_period_end)], ["Cameras", `${data.cameraCount} of ${c.total_camera_limit}`]].map(([k, v]) => (
                  <div key={k}><dt className="text-xs text-ink-400">{k}</dt><dd className="mt-1 text-ink-100">{v}</dd></div>
                ))}
              </dl>
              <h3 className="mt-6 text-xs font-semibold uppercase tracking-wider text-ink-400">Included</h3>
              <ul className="mt-2 grid gap-1.5 text-sm text-ink-200 sm:grid-cols-2">
                {c.features.map((f) => <li key={f} className="flex gap-2"><Check className="mt-0.5 size-4 text-accent-400" />{humanize(f)}</li>)}
              </ul>
            </div>
          ) : <EmptyState title="No active subscription" >Contact Lensmon AI to choose a plan.</EmptyState>}
        </Card>
        <Card>
          <CardHeader title="Payment history" />
          {data.payments.length === 0 ? <EmptyState icon={<CreditCard className="size-6" />} title="No payments yet" /> : (
            <ul className="divide-y divide-ink-700/60 text-sm">{data.payments.map((p) => <li key={p.id} className="flex justify-between px-5 py-2.5"><span>{date(p.captured_at ?? p.created_at)}</span><span>{rupees(p.amount_paise)} · {p.status}</span></li>)}</ul>
          )}
        </Card>
        <Card className="lg:col-span-3">
          <CardHeader title="Invoices" description="GST invoices appear here once online billing is enabled." />
          {data.invoices.length === 0 ? <EmptyState title="No invoices yet" /> : (
            <Table><thead><tr><Th>Number</Th><Th>Issued</Th><Th>Status</Th><Th className="text-right">Total</Th></tr></thead>
              <tbody>{data.invoices.map((i) => <tr key={i.id}><Td className="font-mono">{i.invoice_number}</Td><Td>{date(i.issued_at)}</Td><Td>{humanize(i.status)}</Td><Td className="text-right">{rupees(i.total_paise)}</Td></tr>)}</tbody></Table>
          )}
        </Card>
      </div>
    </>
  );
}
