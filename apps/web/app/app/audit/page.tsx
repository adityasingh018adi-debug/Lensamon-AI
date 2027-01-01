"use client";
import { useApi } from "@/lib/useApi";
import { dateTime } from "@/lib/format";
import { Alert, Card, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";

type Log = { id: number; action: string; target_type: string | null; ip: string | null; created_at: string; actor_name: string | null; actor_role: string | null };

export default function ActivityPage() {
  const { data, error } = useApi<{ logs: Log[] }>("/tenant/audit-logs");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  return (
    <>
      <PageHeader title="Activity log" description="Sign-ins and changes in your company account (latest 100)." />
      <Card>
        <Table stack>
          <thead><tr><Th>Time</Th><Th>Action</Th><Th>By</Th><Th>IP</Th></tr></thead>
          <tbody>{data.logs.map((l) => (
            <tr key={l.id}><Td label="Time" className="whitespace-nowrap">{dateTime(l.created_at)}</Td><Td label="Action" className="font-mono text-xs text-ink-100">{l.action}</Td>
              <Td label="By">{l.actor_name ?? (l.actor_role === "super_admin" ? "Lensmon AI support" : "—")}</Td><Td label="IP" className="font-mono text-xs">{l.ip ?? "—"}</Td></tr>
          ))}</tbody>
        </Table>
      </Card>
    </>
  );
}
