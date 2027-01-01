"use client";
import { useState } from "react";
import { Building2, Pencil, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";

type Branch = { id: string; name: string; code: string | null; address_line: string | null; city: string | null; state: string | null; pincode: string | null;
  timezone: string; contact_name: string | null; contact_phone: string | null; is_active: boolean; camera_count: number };

export default function BranchesPage() {
  const { can } = useSession();
  const manage = can("branches.manage");
  const { data, error, reload } = useApi<{ branches: Branch[] }>("/tenant/branches");
  const [editing, setEditing] = useState<Branch | "new" | null>(null);
  const [deleting, setDeleting] = useState<Branch | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setFormError(null);
    try { await fn(); setEditing(null); setDeleting(null); await reload(); }
    catch (e) { setFormError(errorMessage(e)); } finally { setBusy(false); }
  }

  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const b = editing && editing !== "new" ? editing : null;

  return (
    <>
      <PageHeader title="Locations" description="Your sites. Every camera belongs to a location (branch)."
        actions={manage && <Button onClick={() => { setFormError(null); setEditing("new"); }}><Plus className="size-4" /> Add branch</Button>} />
      <Card>
        {data.branches.length === 0 ? (
          <EmptyState icon={<Building2 className="size-6" />} title="No branches yet"
            action={manage && <Button onClick={() => setEditing("new")}><Plus className="size-4" /> Add your first branch</Button>}>
            Add each site you monitor, such as a store, office or warehouse.
          </EmptyState>
        ) : (
          <Table stack>
            <thead><tr><Th>Branch</Th><Th>Location</Th><Th>Contact</Th><Th className="text-right">Cameras</Th><Th>Status</Th>{manage && <Th></Th>}</tr></thead>
            <tbody>
              {data.branches.map((x) => (
                <tr key={x.id}>
                  <Td><div className="font-medium text-ink-100">{x.name}</div>{x.code && <div className="font-mono text-xs text-ink-400">{x.code}</div>}</Td>
                  <Td label="Location">{[x.city, x.state].filter(Boolean).join(", ") || "—"}</Td>
                  <Td label="Contact">{x.contact_name ?? "—"}{x.contact_phone && <div className="text-xs text-ink-400">{x.contact_phone}</div>}</Td>
                  <Td label="Cameras" className="text-right tabular-nums">{x.camera_count}</Td>
                  <Td label="Status">{x.is_active ? <Badge tone="good" dot>Active</Badge> : <Badge>Inactive</Badge>}</Td>
                  {manage && <Td className="whitespace-nowrap text-right">
                    <Button variant="ghost" onClick={() => { setFormError(null); setEditing(x); }} aria-label={`Edit ${x.name}`}><Pencil className="size-4" /></Button>
                    <Button variant="ghost" onClick={() => { setFormError(null); setDeleting(x); }} aria-label={`Delete ${x.name}`}><Trash2 className="size-4 text-critical" /></Button>
                  </Td>}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Modal open={editing !== null} onClose={() => setEditing(null)} title={b ? `Edit ${b.name}` : "Add branch"} width="max-w-2xl">
        <form key={b?.id ?? "new"} className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
          const body = { ...f, isActive: f.isActive === "on" };
          void run(() => api(b ? `/tenant/branches/${b.id}` : "/tenant/branches", { method: b ? "PATCH" : "POST", body }));
        }}>
          {formError && <Alert tone="critical">{formError}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Branch name"><Input name="name" required maxLength={120} defaultValue={b?.name} /></Field>
            <Field label="Code (optional)"><Input name="code" maxLength={30} defaultValue={b?.code ?? ""} /></Field>
            <Field label="Address"><Input name="addressLine" maxLength={300} defaultValue={b?.address_line ?? ""} /></Field>
            <Field label="City"><Input name="city" maxLength={80} defaultValue={b?.city ?? ""} /></Field>
            <Field label="State"><Input name="state" maxLength={80} defaultValue={b?.state ?? ""} /></Field>
            <Field label="PIN code"><Input name="pincode" maxLength={12} defaultValue={b?.pincode ?? ""} /></Field>
            <Field label="Site contact"><Input name="contactName" maxLength={120} defaultValue={b?.contact_name ?? ""} /></Field>
            <Field label="Contact phone"><Input name="contactPhone" maxLength={30} defaultValue={b?.contact_phone ?? ""} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm text-ink-200"><input type="checkbox" name="isActive" defaultChecked={b?.is_active ?? true} /> Active</label>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setEditing(null)}>Cancel</Button><Button disabled={busy}>Save branch</Button></div>
        </form>
      </Modal>

      <Modal open={deleting !== null} onClose={() => setDeleting(null)} title="Delete branch">
        <div className="space-y-4">
          {formError && <Alert tone="critical">{formError}</Alert>}
          <p className="text-sm text-ink-200">Delete <b className="text-strong">{deleting?.name}</b>? Branches that still have cameras cannot be deleted.</p>
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" disabled={busy} onClick={() => deleting && run(() => api(`/tenant/branches/${deleting.id}`, { method: "DELETE" }))}>Delete</Button></div>
        </div>
      </Modal>
    </>
  );
}
