"use client";
import Link from "next/link";
import { useState } from "react";
import { Plus, Search } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { date, daysUntil, num } from "@/lib/format";
import { Badge, Button, Card, EmptyState, Input, PageHeader, Select, Spinner, Alert, SubscriptionBadge, Table, Td, Th } from "@/components/ui";
import { CreateClientModal } from "./CreateClientModal";
import { RenewPlan } from "./RenewPlan";

type Row = {
  id: string; name: string; slug: string; status: string; contact_email: string | null; city: string | null; created_at: string;
  deleted_at: string | null; plan_name: string | null; subscription_status: string | null; current_period_end: string | null;
  camera_limit: number | null; camera_count: number; cameras_online: number;
};
type List = { total: number; page: number; pageSize: number; tenants: Row[] };

const initials = (n: string) => n.replace(/\[.*?\]/g, "").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

/** Says it only when it matters: ended, or within two weeks. */
function Ending({ at }: { at: string | null }) {
  if (!at) return null;
  const d = daysUntil(at);
  return d > 14 ? null : <div className={d <= 0 ? "text-xs text-critical" : d <= 5 ? "text-xs text-warning" : "text-xs text-ink-400"}>{d < 0 ? `${-d} day${d === -1 ? "" : "s"} ago` : d === 0 ? "today" : `in ${d} day${d === 1 ? "" : "s"}`}</div>;
}

export default function ClientsPage() {
  const { me } = useSession();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const qs = new URLSearchParams({ status, page: String(page), ...(query ? { search: query } : {}) });
  const { data, error, loading, reload } = useApi<List>(`/platform/tenants?${qs}`);

  return (
    <>
      <PageHeader title="Clients" description="Every company subscribed to Lensmon AI."
        actions={me.user.isOwner && <Button onClick={() => setCreating(true)}><Plus className="size-4" /> New client</Button>} />

      <Card>
        <form className="flex flex-wrap items-center gap-3 border-b border-ink-700 p-4" onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(search.trim()); }}>
          <div className="relative min-w-60 flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-ink-400" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, email or ID" className="pl-9" aria-label="Search clients" />
          </div>
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-44" aria-label="Filter by status">
            <option value="all">All clients</option>
            <option value="active">Account active</option>
            <option value="suspended">Suspended</option>
            <option value="trialing">On trial</option>
            <option value="expired">Subscription expired</option>
            <option value="deleted">Deleted (restorable)</option>
          </Select>
          <Button type="submit" variant="secondary">Search</Button>
        </form>

        {error && <div className="p-4"><Alert tone="critical">{error}</Alert></div>}
        {loading && !data ? <Spinner /> : data && data.tenants.length === 0 ? (
          <EmptyState title={query || status !== "all" ? "No clients match these filters" : "No clients yet"}
            action={!query && status === "all" ? <Button onClick={() => setCreating(true)}><Plus className="size-4" /> Create your first client</Button> : undefined}>
            {!query && status === "all" && "Create a client to give a company its own secure Lensmon AI account."}
          </EmptyState>
        ) : data && (
          <>
            <Table stack>
              <thead><tr><Th>Client</Th><Th>Account</Th><Th>Plan</Th><Th>Subscription</Th><Th>Cameras</Th><Th>Renews / ends</Th><Th className="relative"><span className="sr-only">Renew</span></Th></tr></thead>
              <tbody>
                {data.tenants.map((t) => (
                  <tr key={t.id} className="hover:bg-ink-750/40">
                    <Td><div className="flex items-center gap-3">
                      <span className="lm-tile size-9 text-xs font-semibold text-ink-100" aria-hidden>{initials(t.name)}</span>
                      <div className="min-w-0"><Link href={`/admin/clients/${t.id}`} className="font-medium text-ink-100 hover:text-accent-300">{t.name}</Link>
                      <div className="break-words text-xs text-ink-400">{t.contact_email ?? t.slug}{t.city ? ` · ${t.city}` : ""}</div></div></div>
                    </Td>
                    <Td label="Account">{t.deleted_at ? <Badge tone="critical">Deleted</Badge> : t.status === "active" ? <Badge tone="good" dot>Active</Badge> : <Badge tone="critical" dot>Suspended</Badge>}</Td>
                    <Td label="Plan">{t.plan_name ?? "—"}</Td>
                    <Td label="Subscription"><SubscriptionBadge status={t.subscription_status} /></Td>
                    <Td label="Cameras" className="tabular-nums"><div className="w-32"><div className="flex justify-between gap-2"><span>{num(t.camera_count)} <span className="text-ink-400">of {t.camera_limit ?? "—"}</span></span>
                      <span className={t.camera_count && t.cameras_online < t.camera_count ? "text-xs text-warning" : "text-xs text-ink-400"}>{t.cameras_online} online</span></div>
                      {!!t.camera_limit && <div className="lm-well mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink-900"><div className="h-full rounded-full bg-accent-500" style={{ width: `${Math.min(100, (t.camera_count / t.camera_limit) * 100)}%` }} /></div>}</div></Td>
                    <Td label="Renews / ends"><div>{date(t.current_period_end)}<Ending at={t.current_period_end} /></div></Td>
                    <Td>{!t.deleted_at && t.subscription_status && <div className="flex sm:justify-end"><RenewPlan tenantId={t.id} name={t.name} status={t.subscription_status} onDone={reload} /></div>}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <div className="flex items-center justify-between px-4 py-3 text-xs text-ink-400">
              <span>{data.total} client{data.total === 1 ? "" : "s"}</span>
              <div className="flex gap-2">
                <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
                <Button variant="secondary" disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>Next</Button>
              </div>
            </div>
          </>
        )}
      </Card>
      <CreateClientModal open={creating} onClose={() => setCreating(false)} onCreated={reload} />
    </>
  );
}
