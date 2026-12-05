"use client";
import { useApi } from "@/lib/useApi";
import { dateTime, humanize } from "@/lib/format";
import { Alert, Card, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";

type Log = { id: number; action: string; target_type: string | null; target_id: string | null; ip: string | null; created_at: string; tenant_name: string | null; actor_name: string | null; actor_role: string | null };

export default function AuditPage() {
  const { data, error } = useApi<{ logs: Log[] }>("/platform/audit-logs?limit=200");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  return (
    <>
      <PageHeader title="Audit log" description="Append-only record of sign-ins and administrative actions across the platform (latest 200)." />
      <Card>
        <Table>
          <thead><tr><Th>Time</Th><Th>Action</Th><Th>Actor</Th><Th>Client</Th><Th>Target</Th><Th>IP</Th></tr></thead>
          <tbody>
            {data.logs.map((l) => (
              <tr key={l.id}>
                <Td className="whitespace-nowrap">{dateTime(l.created_at)}</Td>
                <Td><span className="font-mono text-xs text-ink-100">{l.action}</span></Td>
                <Td>{l.actor_name ?? "—"}{l.actor_role && <div className="text-xs text-ink-400">{humanize(l.actor_role)}</div>}</Td>
                <Td>{l.tenant_name ?? "Platform"}</Td>
                <Td className="text-xs">{l.target_type ? `${l.target_type}` : "—"}</Td>
                <Td className="font-mono text-xs">{l.ip ?? "—"}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </>
  );
}
