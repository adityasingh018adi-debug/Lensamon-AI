"use client";
import { api } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { dateTime } from "@/lib/format";
import { Alert, Card, EmptyState, PageHeader, Select, Spinner, Table, Td, Th } from "@/components/ui";

type Req = { id: string; full_name: string; company: string; email: string; phone: string | null; camera_count: number | null; message: string | null; status: string; created_at: string };

export default function RequestsPage() {
  const { data, error, reload } = useApi<{ requests: Req[] }>("/platform/demo-requests");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  return (
    <>
      <PageHeader title="Demo & trial requests" description="Submitted from the website's contact and registration forms. Convert a request by creating the client under Clients." />
      <Card>
        {data.requests.length === 0 ? <EmptyState title="No requests yet" /> : (
          <Table>
            <thead><tr><Th>Received</Th><Th>Contact</Th><Th>Company</Th><Th className="text-right">Cameras</Th><Th>Message</Th><Th>Status</Th></tr></thead>
            <tbody>
              {data.requests.map((r) => (
                <tr key={r.id}>
                  <Td className="whitespace-nowrap">{dateTime(r.created_at)}</Td>
                  <Td><div className="text-ink-100">{r.full_name}</div><a href={`mailto:${r.email}`} className="text-xs text-accent-300">{r.email}</a>{r.phone && <div className="text-xs text-ink-400">{r.phone}</div>}</Td>
                  <Td>{r.company}</Td>
                  <Td className="text-right tabular-nums">{r.camera_count ?? "—"}</Td>
                  <Td className="max-w-xs whitespace-pre-line text-xs">{r.message ?? "—"}</Td>
                  <Td>
                    <Select value={r.status} className="w-32" aria-label="Request status"
                      onChange={async (e) => { await api(`/platform/demo-requests/${r.id}`, { method: "PATCH", body: { status: e.target.value } }); await reload(); }}>
                      <option value="new">New</option><option value="contacted">Contacted</option><option value="converted">Converted</option><option value="closed">Closed</option>
                    </Select>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
