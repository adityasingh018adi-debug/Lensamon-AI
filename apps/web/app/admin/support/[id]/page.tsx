"use client";
import Link from "next/link";
import { use, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { dateTime, relative } from "@/lib/format";
import { Alert, Button, Card, CardHeader, Field, PageHeader, Select, Spinner, SubscriptionBadge, Textarea } from "@/components/ui";
import { PRIORITIES, PriorityBadge, Thread, TicketStatus, categoryLabel, type Message } from "@/components/support";

type Ticket = { id: string; ticket_no: number; subject: string; category: string; priority: string; status: string; created_at: string; first_response_at: string | null; resolved_at: string | null; closed_at: string | null; tenant_id: string; tenant_name: string; tenant_status: string; created_by_name: string | null; created_by_email: string | null; assigned_to: string | null; assigned_to_name: string | null; plan_name: string | null; subscription_status: string | null };

export default function StaffTicket({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi<{ ticket: Ticket; messages: Message[] }>(`/platform/support/tickets/${id}`);
  const { data: staff } = useApi<{ staff: { id: string; full_name: string; email: string }[] }>("/platform/support/staff");
  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  const [after, setAfter] = useState("pending");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const t = data.ticket;

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      await api(`/platform/support/tickets/${id}/messages`, { method: "POST", body: internal ? { body, internal: true } : { body, status: after } });
      setBody(""); setInternal(false); await reload();
    } catch (e2) { setErr(errorMessage(e2)); } finally { setBusy(false); }
  }
  async function patch(change: Record<string, unknown>) {
    setErr(null);
    try { await api(`/platform/support/tickets/${id}`, { method: "PATCH", body: change }); await reload(); } catch (e2) { setErr(errorMessage(e2)); }
  }

  return (
    <>
      <Link href="/admin/support" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Support tickets</Link>
      <PageHeader title={`#${t.ticket_no} ${t.subject}`}
        description={<span className="inline-flex flex-wrap items-center gap-2"><TicketStatus status={t.status} staff /><PriorityBadge priority={t.priority} /> {categoryLabel(t.category)} · opened {dateTime(t.created_at)}</span>} />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_300px]">
        <div className="space-y-4">
          <Thread messages={data.messages} staffView />
          {t.status === "closed" ? <Alert tone="neutral">This ticket is closed. You can still add internal notes.</Alert> : null}
          <Card className="p-4">
            <form onSubmit={send} className="space-y-3">
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <label className="inline-flex items-center gap-2"><input type="radio" checked={!internal} disabled={t.status === "closed"} onChange={() => setInternal(false)} /> Reply to client</label>
                <label className="inline-flex items-center gap-2"><input type="radio" checked={internal || t.status === "closed"} onChange={() => setInternal(true)} /> Internal note</label>
              </div>
              <Textarea required rows={5} maxLength={10000} value={body} onChange={(e) => setBody(e.target.value)}
                placeholder={internal || t.status === "closed" ? "Only Lensmon AI staff can see this." : "The client receives this by email."} />
              {err && <Alert tone="critical">{err}</Alert>}
              <div className="flex flex-wrap items-center justify-end gap-3">
                {!internal && t.status !== "closed" && (
                  <Select className="w-56" value={after} onChange={(e) => setAfter(e.target.value)} aria-label="Status after reply">
                    <option value="pending">Then wait on client</option><option value="resolved">Then mark resolved</option><option value="open">Keep open</option>
                  </Select>
                )}
                <Button disabled={busy || !body.trim()}>{busy ? "Saving…" : internal || t.status === "closed" ? "Add note" : "Send reply"}</Button>
              </div>
            </form>
          </Card>
        </div>
        <div className="space-y-4">
          <Card>
            <CardHeader title="Client" />
            <dl className="space-y-2 px-5 py-4 text-sm">
              <div><dt className="text-xs text-ink-400">Company</dt><dd><Link className="text-accent-300 hover:underline" href={`/admin/clients/${t.tenant_id}`}>{t.tenant_name}</Link></dd></div>
              <div><dt className="text-xs text-ink-400">Plan</dt><dd className="flex items-center gap-2">{t.plan_name ?? "None"} <SubscriptionBadge status={t.subscription_status} /></dd></div>
              <div><dt className="text-xs text-ink-400">Opened by</dt><dd>{t.created_by_name ?? "Former user"}{t.created_by_email ? <div className="text-xs text-ink-400">{t.created_by_email}</div> : null}</dd></div>
              <div><dt className="text-xs text-ink-400">First reply</dt><dd>{t.first_response_at ? `${relative(t.first_response_at)}` : "Not yet"}</dd></div>
            </dl>
          </Card>
          <Card>
            <CardHeader title="Handling" />
            <div className="space-y-4 px-5 py-4">
              <Field label="Assigned to">
                <Select value={t.assigned_to ?? ""} onChange={(e) => patch({ assignedTo: e.target.value || null })}>
                  <option value="">Unassigned</option>
                  {staff?.staff.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
                </Select>
              </Field>
              <Field label="Priority">
                <Select value={t.priority} onChange={(e) => patch({ priority: e.target.value })}>{PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</Select>
              </Field>
              <Field label="Status">
                <Select value={t.status} onChange={(e) => patch({ status: e.target.value })}>
                  <option value="open">Open</option><option value="pending">Waiting on client</option><option value="resolved">Resolved (emails the client)</option><option value="closed">Closed</option>
                </Select>
              </Field>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
