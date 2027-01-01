"use client";
import Link from "next/link";
import { use, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { dateTime } from "@/lib/format";
import { Alert, Button, Card, PageHeader, Spinner, Textarea } from "@/components/ui";
import { PriorityBadge, Thread, TicketStatus, categoryLabel, type Message } from "@/components/support";

type Detail = { ticket: { id: string; ticket_no: number; subject: string; category: string; priority: string; status: string; created_at: string; created_by_name: string | null }; messages: Message[] };

export default function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi<Detail>(`/tenant/support/tickets/${id}`);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const t = data.ticket;
  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { await api(`/tenant/support/tickets/${id}/messages`, { method: "POST", body: { body } }); setBody(""); await reload(); }
    catch (e2) { setErr(errorMessage(e2)); } finally { setBusy(false); }
  }
  async function close() {
    if (!confirm("Close this ticket? You can open a new one later if needed.")) return;
    try { await api(`/tenant/support/tickets/${id}/close`, { method: "POST" }); await reload(); } catch (e2) { setErr(errorMessage(e2)); }
  }
  return (
    <>
      <Link href="/app/support" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> Support</Link>
      <PageHeader title={`#${t.ticket_no} ${t.subject}`}
        description={<span className="inline-flex flex-wrap items-center gap-2"><TicketStatus status={t.status} /><PriorityBadge priority={t.priority} /> {categoryLabel(t.category)} · opened by {t.created_by_name ?? "a former user"} on {dateTime(t.created_at)}</span>}
        actions={t.status !== "closed" ? <Button variant="secondary" onClick={close}>Close ticket</Button> : undefined} />
      <div className="max-w-3xl space-y-4">
        <Thread messages={data.messages} />
        {t.status === "closed" ? (
          <Alert tone="neutral">This ticket is closed. <Link className="underline" href="/app/support">Open a new ticket</Link> if you still need help.</Alert>
        ) : (
          <Card className="p-4">
            <form onSubmit={send} className="space-y-3">
              <label className="block text-xs font-medium text-ink-200" htmlFor="reply">Reply</label>
              <Textarea id="reply" required rows={4} maxLength={10000} value={body} onChange={(e) => setBody(e.target.value)} placeholder={t.status === "resolved" ? "Replying reopens the ticket." : "Write your reply"} />
              {err && <Alert tone="critical">{err}</Alert>}
              <div className="flex justify-end"><Button disabled={busy || !body.trim()}>{busy ? "Sending…" : "Send reply"}</Button></div>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}
