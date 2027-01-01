"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { LifeBuoy, Plus } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { relative } from "@/lib/format";
import { Alert, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td, Textarea, Th, cx } from "@/components/ui";
import { CATEGORIES, PRIORITIES, PriorityBadge, TicketStatus, categoryLabel } from "@/components/support";

type Ticket = { id: string; ticket_no: number; subject: string; category: string; priority: string; status: string; last_message_at: string; last_message_by: string; created_by_name: string | null; messages: number };
const TABS = [{ key: "active", label: "Active" }, { key: "resolved", label: "Resolved" }, { key: "closed", label: "Closed" }, { key: "all", label: "All" }];

export default function SupportPage() {
  const [tab, setTab] = useState("active");
  const [open, setOpen] = useState(false);
  const { data, error } = useApi<{ tickets: Ticket[]; counts: { active: number; awaiting_you: number; total: number } }>(`/tenant/support/tickets?status=${tab}`);
  return (
    <>
      <PageHeader title="Help and support" description="Ask Lensmon AI for help. We reply by email and here."
        actions={<Button onClick={() => setOpen(true)}><Plus className="size-4" /> New ticket</Button>} />
      {data && data.counts.awaiting_you > 0 && <div className="mb-4"><Alert tone="warning">{data.counts.awaiting_you} ticket{data.counts.awaiting_you === 1 ? " is" : "s are"} waiting for your reply.</Alert></div>}
      <div className="mb-4 flex gap-1" role="tablist">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
            className={cx("rounded-lg px-3 py-1.5 text-sm", tab === t.key ? "bg-ink-750 text-strong" : "text-ink-300 hover:text-strong")}>{t.label}</button>
        ))}
      </div>
      {error && <Alert tone="critical">{error}</Alert>}
      {!data ? (!error && <Spinner />) : data.tickets.length === 0 ? (
        <Card><EmptyState icon={<LifeBuoy className="size-8" />} title={tab === "active" ? "No open tickets" : "No tickets here"}
          action={<Button variant="secondary" onClick={() => setOpen(true)}>Open a ticket</Button>}>
          Tell us about a camera problem, an alert question or anything about your account.
        </EmptyState></Card>
      ) : (
        <Card>
          <Table stack>
            <thead><tr><Th>Ticket</Th><Th>Subject</Th><Th>Category</Th><Th>Priority</Th><Th>Status</Th><Th>Last update</Th></tr></thead>
            <tbody>
              {data.tickets.map((t) => (
                <tr key={t.id} className="border-t border-ink-700/60">
                  <Td label="Ticket" className="tabular-nums text-ink-300">#{t.ticket_no}</Td>
                  <Td label="Subject"><Link href={`/app/support/${t.id}`} className="font-medium text-accent-300 hover:underline">{t.subject}</Link>
                    <div className="text-xs text-ink-400">{t.created_by_name ?? "Former user"} · {t.messages} message{t.messages === 1 ? "" : "s"}</div></Td>
                  <Td label="Category" className="text-ink-300">{categoryLabel(t.category)}</Td>
                  <Td label="Priority"><PriorityBadge priority={t.priority} /></Td>
                  <Td label="Status"><TicketStatus status={t.status} /></Td>
                  <Td label="Last update" className="text-ink-300">{relative(t.last_message_at)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
      <NewTicket open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function NewTicket({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [f, setF] = useState({ subject: "", category: "general", priority: "normal", body: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const r = await api<{ ticket: { id: string } }>("/tenant/support/tickets", { method: "POST", body: f });
      router.push(`/app/support/${r.ticket.id}`);
    } catch (e2) { setErr(errorMessage(e2)); setBusy(false); }
  }
  return (
    <Modal open={open} title="New support ticket" onClose={onClose} width="max-w-xl">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Subject"><Input required minLength={3} maxLength={200} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder="For example: Gate camera offline since this morning" /></Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Category"><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</Select></Field>
          <Field label="Priority"><Select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</Select></Field>
        </div>
        <Field label="Message" hint="Include the camera and branch name, and when it started. Never send camera passwords.">
          <Textarea required rows={6} maxLength={10000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
        </Field>
        {err && <Alert tone="critical">{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={busy}>{busy ? "Sending…" : "Send"}</Button></div>
      </form>
    </Modal>
  );
}
