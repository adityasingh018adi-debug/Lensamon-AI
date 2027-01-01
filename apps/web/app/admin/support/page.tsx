"use client";
import Link from "next/link";
import { useState } from "react";
import { LifeBuoy } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { relative } from "@/lib/format";
import { Alert, Card, EmptyState, Field, Input, PageHeader, Select, Spinner, Stat, Table, Td, Th } from "@/components/ui";
import { PriorityBadge, TicketStatus, categoryLabel } from "@/components/support";

type Row = { id: string; ticket_no: number; subject: string; category: string; priority: string; status: string; last_message_at: string; last_message_by: string; tenant_id: string; tenant_name: string; assigned_to_name: string | null; first_response_at: string | null; created_at: string };
type Counts = { awaiting_staff: number; active: number; unassigned: number; urgent: number };

export default function SupportQueue() {
  const [status, setStatus] = useState("active");
  const [assigned, setAssigned] = useState("any");
  const [q, setQ] = useState("");
  const params = new URLSearchParams({ status, assigned });
  if (q.trim()) params.set("q", q.trim());
  const { data, error } = useApi<{ tickets: Row[]; counts: Counts }>(`/platform/support/tickets?${params}`);
  return (
    <>
      <PageHeader title="Support tickets" description="Client tickets. Tickets waiting on Lensmon AI are listed first, then by priority." />
      {data && (
        <div className="mb-5 grid grid-cols-2 gap-4 md:grid-cols-4">
          <Stat label="Waiting on us" value={data.counts.awaiting_staff} tone={data.counts.awaiting_staff ? "warning" : undefined} />
          <Stat label="Urgent open" value={data.counts.urgent} tone={data.counts.urgent ? "critical" : undefined} />
          <Stat label="Unassigned" value={data.counts.unassigned} />
          <Stat label="Active" value={data.counts.active} sub="open or waiting on client" />
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-44"><Field label="Status"><Select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="active">Active</option><option value="open">Open</option><option value="pending">Waiting on client</option><option value="resolved">Resolved</option><option value="closed">Closed</option><option value="all">All</option>
        </Select></Field></div>
        <div className="w-44"><Field label="Assigned"><Select value={assigned} onChange={(e) => setAssigned(e.target.value)}>
          <option value="any">Anyone</option><option value="me">Me</option><option value="unassigned">Unassigned</option>
        </Select></Field></div>
        <div className="w-64"><Field label="Search"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Subject, client or #number" /></Field></div>
      </div>
      {error && <Alert tone="critical">{error}</Alert>}
      {!data ? (!error && <Spinner />) : data.tickets.length === 0 ? (
        <Card><EmptyState icon={<LifeBuoy className="size-8" />} title="No tickets match">Nothing to do here.</EmptyState></Card>
      ) : (
        <Card>
          <Table stack>
            <thead><tr><Th>Ticket</Th><Th>Client</Th><Th>Subject</Th><Th>Priority</Th><Th>Status</Th><Th>Assigned</Th><Th>Last message</Th></tr></thead>
            <tbody>
              {data.tickets.map((t) => (
                <tr key={t.id} className="border-t border-ink-700/60">
                  <Td className="tabular-nums text-ink-300">#{t.ticket_no}</Td>
                  <Td label="Client"><Link className="text-ink-200 hover:underline" href={`/admin/clients/${t.tenant_id}`}>{t.tenant_name}</Link></Td>
                  <Td label="Subject"><Link className="font-medium text-accent-300 hover:underline" href={`/admin/support/${t.id}`}>{t.subject}</Link><div className="text-xs text-ink-400">{categoryLabel(t.category)}{!t.first_response_at ? " · no reply yet" : ""}</div></Td>
                  <Td label="Priority"><PriorityBadge priority={t.priority} /></Td>
                  <Td label="Status"><TicketStatus status={t.status} staff /></Td>
                  <Td label="Assigned" className="text-ink-300">{t.assigned_to_name ?? "—"}</Td>
                  <Td label="Last message" className="text-ink-300">{relative(t.last_message_at)} <span className="text-xs text-ink-400">({t.last_message_by === "client" ? "client" : "us"})</span></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
    </>
  );
}
