"use client";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { dateTime, humanize } from "@/lib/format";
import { Alert, Button, Card, EmptyState, Input, PageHeader, Select, Spinner, Table, Td, Th } from "@/components/ui";

type Log = { id: string; action: string; target_type: string | null; ip: string | null; created_at: string; metadata: Record<string, unknown> | null; tenant_name: string | null; actor_name: string | null; actor_role: string | null };
type Page = { logs: Log[]; more: boolean };

/** "platform.tenant_created" → "Client created" */
const words = (a: string) => { const t = (a.split(".").slice(1).join(" ") || a).replace(/_/g, " ").replace(/\btenant\b/g, "client").replace(/\b2fa\b/g, "two-factor"); return t[0]!.toUpperCase() + t.slice(1); };

const details = (m: Log["metadata"]) => Object.entries(m ?? {}).filter(([, v]) => v !== null && typeof v !== "object").slice(0, 4).map(([k, v]) => `${humanize(k)}: ${String(v)}`).join(" · ");

export default function AuditPage() {
  const [kind, setKind] = useState("all"), [typed, setTyped] = useState(""), [q, setQ] = useState("");
  const [data, setData] = useState<Page | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { const w = setTimeout(() => setQ(typed.trim()), 350); return () => clearTimeout(w); }, [typed]);
  const url = (before?: string) => `/platform/audit-logs?${new URLSearchParams({ limit: "50", kind, ...(q && { q }), ...(before && { before }) })}`;
  useEffect(() => {
    const stop = new AbortController();
    setError(null);
    api<Page>(url(), { signal: stop.signal }).then(setData).catch((e) => { if (!stop.signal.aborted) setError(errorMessage(e)); });
    return () => stop.abort();
  }, [kind, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const older = async () => {
    setBusy(true);
    try { const p = await api<Page>(url(data!.logs.at(-1)!.id)); setData({ logs: [...data!.logs, ...p.logs], more: p.more }); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <PageHeader title="Audit log" description="Every sign-in and every change, by anyone. Nobody can edit or delete an entry from this app." />
      <Card>
        <div className="flex flex-wrap gap-2 border-b border-ink-700 p-4">
          <Input aria-label="Search the log" placeholder="Search person, client, action or IP" value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={100} className="min-w-52 flex-1" />
          <Select aria-label="Kind" className="!w-auto" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="all">Everything</option><option value="sign_in">Sign-in and security</option><option value="clients">Clients and access</option><option value="billing">Plans and payments</option>
          </Select>
        </div>
        {error && <div className="p-4"><Alert tone="critical">{error}</Alert></div>}
        {!data ? !error && <Spinner /> : data.logs.length === 0 ? <EmptyState title="Nothing matches" /> : (
          <Table stack>
            <thead><tr><Th>Action</Th><Th>Who</Th><Th>Client</Th><Th>IP address</Th><Th>Time</Th></tr></thead>
            <tbody>
              {data.logs.map((l) => (
                <tr key={l.id}>
                  <Td><div className="font-medium text-ink-100">{words(l.action)}</div><div className="max-w-md break-words text-xs text-ink-400">{details(l.metadata) || l.action}</div></Td>
                  <Td label="Who"><div>{l.actor_name ?? "System"}{l.actor_role && <div className="text-xs text-ink-400">{humanize(l.actor_role)}</div>}</div></Td>
                  <Td label="Client">{l.tenant_name ?? "Platform"}</Td>
                  <Td label="IP address" className="font-mono text-xs">{l.ip ?? "—"}</Td>
                  <Td label="Time" className="whitespace-nowrap">{dateTime(l.created_at)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {data?.more && <div className="border-t border-ink-700 p-4 text-center"><Button variant="secondary" disabled={busy} onClick={() => void older()}>{busy ? "Loading…" : "Show older"}</Button></div>}
      </Card>
    </>
  );
}
