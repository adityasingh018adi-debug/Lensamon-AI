"use client";
import { Printer } from "lucide-react";
import { humanize, money as rupees } from "@/lib/format";

/** Invoices are Indian tax documents: always show dates in India time. */
const date = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "—");
import { Button } from "@/components/ui";

export type Invoice = {
  id: string; invoice_number: string; status: string; period_start: string | null; period_end: string | null;
  subtotal_paise: number; credit_paise: number; discount_paise: number; cgst_paise: number; sgst_paise: number; igst_paise: number; total_paise: number;
  currency: string; buyer_gstin: string | null; place_of_supply: string | null; gst_rate_bp: number | null;
  line_items: { description: string; sac: string | null; amount_paise: number }[];
  seller: { legal_name: string; gstin: string | null; address: string; state_code: string; state: string | null; email: string | null; phone: string | null; sac_code: string | null } | null;
  buyer: { name: string; gstin: string | null; address: string | null; email: string | null } | null;
  issued_at: string | null; paid_at: string | null;
};
export type InvoicePayment = { provider: string; method: string | null; reference: string | null; amount_paise: number; refunded_paise: number; status: string; captured_at: string | null; provider_payment_id: string | null };

const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 2 : 0)}%`;

/** A printable GST invoice on a white sheet. "Print / Save as PDF" uses the browser's print dialog. */
export function InvoiceView({ invoice: i, payments, states }: { invoice: Invoice; payments: InvoicePayment[]; states?: Record<string, string> }) {
  const rate = i.gst_rate_bp ?? 0;
  const taxable = i.subtotal_paise - i.credit_paise - i.discount_paise;
  const taxInvoice = !!i.seller?.gstin;
  const pos = i.place_of_supply ? `${states?.[i.place_of_supply] ?? ""} (${i.place_of_supply})`.trim() : "—";
  const row = (label: string, value: string, strong = false) => (
    <div className={`flex justify-between py-1 ${strong ? "border-t border-slate-300 pt-2 text-base font-semibold text-slate-900" : "text-slate-700"}`}><span>{label}</span><span className="tabular-nums">{value}</span></div>
  );
  return (
    <div>
      <div className="no-print mb-4 flex justify-end"><Button onClick={() => window.print()}><Printer className="size-4" /> Print / Save as PDF</Button></div>
      <article className="print-sheet mx-auto max-w-3xl rounded-lg bg-white p-8 text-sm text-slate-800 shadow-xl">
        <header className="flex flex-wrap items-start justify-between gap-6 border-b border-slate-200 pb-5">
          <div>
            <div className="text-lg font-semibold text-slate-900">{i.seller?.legal_name}</div>
            <div className="mt-1 max-w-xs whitespace-pre-line text-slate-600">{i.seller?.address}</div>
            {i.seller?.state && <div className="text-slate-600">State: {i.seller.state} ({i.seller.state_code})</div>}
            {i.seller?.gstin && <div className="mt-1 font-medium">GSTIN: {i.seller.gstin}</div>}
            {(i.seller?.email || i.seller?.phone) && <div className="text-slate-600">{[i.seller?.email, i.seller?.phone].filter(Boolean).join(" · ")}</div>}
          </div>
          <div className="text-right">
            <div className="text-xl font-semibold uppercase tracking-wide text-slate-900">{taxInvoice ? "Tax invoice" : "Invoice"}</div>
            <div className="mt-2 font-mono text-base">{i.invoice_number}</div>
            <div className="text-slate-600">Date: {date(i.issued_at)}</div>
            <div className="mt-1 inline-block rounded bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">{humanize(i.status)}</div>
          </div>
        </header>

        <section className="grid gap-4 border-b border-slate-200 py-5 sm:grid-cols-2">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Billed to</div>
            <div className="mt-1 font-medium text-slate-900">{i.buyer?.name}</div>
            {i.buyer?.address && <div className="text-slate-600">{i.buyer.address}</div>}
            <div className="text-slate-600">GSTIN: {i.buyer_gstin ?? "Unregistered"}</div>
          </div>
          <div className="sm:text-right">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Place of supply</div>
            <div className="mt-1 text-slate-900">{pos}</div>
            {i.period_start && <div className="mt-2 text-slate-600">Service period: {date(i.period_start)} – {date(i.period_end)}</div>}
          </div>
        </section>

        <table className="mt-5 w-full text-left">
          <thead><tr className="border-b border-slate-300 text-xs uppercase tracking-wide text-slate-500"><th className="py-2">Description</th><th className="py-2">SAC</th><th className="py-2 text-right">Amount</th></tr></thead>
          <tbody>{i.line_items.map((l, n) => (
            <tr key={n} className="border-b border-slate-100"><td className="py-2 pr-4">{l.description}</td><td className="py-2 pr-4 font-mono text-xs">{l.sac ?? "—"}</td><td className="py-2 text-right tabular-nums">{rupees(l.amount_paise)}</td></tr>
          ))}</tbody>
        </table>

        <div className="ml-auto mt-4 w-full max-w-xs">
          {row("Subtotal", rupees(i.subtotal_paise))}
          {i.credit_paise > 0 && row("Credit for unused period", `− ${rupees(i.credit_paise)}`)}
          {i.discount_paise > 0 && row("Discount", `− ${rupees(i.discount_paise)}`)}
          {(i.credit_paise > 0 || i.discount_paise > 0) && row("Taxable value", rupees(taxable))}
          {i.cgst_paise > 0 && row(`CGST @ ${pct(rate / 2)}`, rupees(i.cgst_paise))}
          {i.sgst_paise > 0 && row(`SGST @ ${pct(rate / 2)}`, rupees(i.sgst_paise))}
          {i.igst_paise > 0 && row(`IGST @ ${pct(rate)}`, rupees(i.igst_paise))}
          {row("Total", rupees(i.total_paise), true)}
        </div>

        <section className="mt-6 border-t border-slate-200 pt-4 text-xs text-slate-600">
          {payments.map((p, n) => (
            <div key={n}>
              Paid {rupees(p.amount_paise)} on {date(p.captured_at)} {p.provider === "razorpay" ? `via Razorpay${p.method ? ` (${humanize(p.method)})` : ""}, payment ${p.provider_payment_id}` : `by ${humanize(p.method ?? "manual payment")}${p.reference ? `, ref. ${p.reference}` : ""}`}.
              {p.refunded_paise > 0 && ` Refunded ${rupees(p.refunded_paise)}.`}
            </div>
          ))}
          {!taxInvoice && <div className="mt-2">The supplier is not registered under GST; no GST is charged.</div>}
          <div className="mt-2">This is a computer-generated invoice and does not need a signature.</div>
        </section>
      </article>
    </div>
  );
}
