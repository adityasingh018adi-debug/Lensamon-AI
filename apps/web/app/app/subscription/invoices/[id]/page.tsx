"use client";
import Link from "next/link";
import { use } from "react";
import { ArrowLeft } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { Alert, Spinner } from "@/components/ui";
import { InvoiceView, type Invoice, type InvoicePayment } from "@/components/InvoiceView";
import { GST_STATE_NAMES } from "@/lib/gst-states";

export default function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error } = useApi<{ invoice: Invoice; payments: InvoicePayment[] }>(`/tenant/billing/invoices/${id}`);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  return (
    <>
      <Link href="/app/subscription" className="no-print mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Subscription & billing</Link>
      <InvoiceView invoice={data.invoice} payments={data.payments} states={GST_STATE_NAMES} />
    </>
  );
}
