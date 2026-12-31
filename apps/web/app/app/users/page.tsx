"use client";
import { useState } from "react";
import { Camera, KeyRound, Pencil, Trash2, UserPlus } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { humanize, relative } from "@/lib/format";
import { Alert, Badge, Button, Card, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td, Th } from "@/components/ui";
import { InviteResult } from "@/components/InviteResult";
import { CameraAccessModal } from "./CameraAccessModal";

type U = { id: string; email: string; full_name: string; phone: string | null; role: "client_admin" | "client_viewer"; status: string; extra_permissions: string[]; last_login_at: string | null; totp_enabled: boolean };
const PERM_LABEL: Record<string, string> = { "alerts.manage": "Manage alerts", "cameras.manage": "Configure cameras", "billing.manage": "View billing", "support.manage": "Raise support tickets", "hygiene.record": "Fill in kitchen hygiene" };

export default function UsersPage() {
  const { me } = useSession();
  const { data, error, reload } = useApi<{ users: U[]; grantablePermissions: string[] }>("/tenant/users");
  const [dialog, setDialog] = useState<null | "invite" | U>(null);
  const [removing, setRemoving] = useState<U | null>(null);
  const [access, setAccess] = useState<U | null>(null);
  const [resetting, setResetting] = useState<U | null>(null);
  const [invite, setInvite] = useState<{ emailed: boolean; link: string | null } | null>(null);
  const [role, setRole] = useState<"client_admin" | "client_viewer">("client_viewer");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>, close = true) {
    setBusy(true); setFormError(null);
    try { await fn(); if (close) { setDialog(null); setRemoving(null); } await reload(); }
    catch (e) { setFormError(errorMessage(e)); } finally { setBusy(false); }
  }

  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const editing = dialog && dialog !== "invite" ? dialog : null;
  const openDialog = (d: "invite" | U) => { setFormError(null); setInvite(null); setRole(d === "invite" ? "client_viewer" : d.role); setDialog(d); };
  const perms = (f: FormData) => data.grantablePermissions.filter((p) => f.get(`perm:${p}`) === "on");

  return (
    <>
      <PageHeader title="Team and access" description="Client Admins manage the company account. Viewers have read-only access to authorised cameras, alerts and reports."
        actions={<Button onClick={() => openDialog("invite")}><UserPlus className="size-4" /> Invite user</Button>} />
      <Card>
        <Table>
          <thead><tr><Th>User</Th><Th>Role</Th><Th>Extra permissions</Th><Th>Status</Th><Th>Two-factor</Th><Th>Last sign-in</Th><Th></Th></tr></thead>
          <tbody>
            {data.users.map((u) => (
              <tr key={u.id}>
                <Td><div className="text-ink-100">{u.full_name}{u.id === me.user.id && <span className="ml-2 text-xs text-ink-400">(you)</span>}</div><div className="text-xs text-ink-400">{u.email}</div></Td>
                <Td>{u.role === "client_admin" ? <Badge tone="accent">Client Admin</Badge> : <Badge>Viewer</Badge>}</Td>
                <Td className="text-xs">{u.extra_permissions.length ? u.extra_permissions.map((p) => PERM_LABEL[p] ?? p).join(", ") : "—"}</Td>
                <Td><Badge tone={u.status === "active" ? "good" : u.status === "invited" ? "accent" : "neutral"} dot>{humanize(u.status)}</Badge></Td>
                <Td>{u.totp_enabled ? <Badge tone="good">On</Badge> : <span className="text-xs text-ink-400">Off</span>}</Td>
                <Td>{relative(u.last_login_at)}</Td>
                <Td className="whitespace-nowrap text-right">
                  {u.totp_enabled && u.id !== me.user.id &&
                    <Button variant="ghost" onClick={() => { setFormError(null); setResetting(u); }} aria-label={`Reset two-factor for ${u.full_name}`} title="Reset two-factor (lost phone)"><KeyRound className="size-4" /></Button>}
                  {u.status === "invited" && <Button variant="ghost" onClick={() => { openDialog("invite"); void run(async () => setInvite((await api<{ invitation: { emailed: boolean; link: string | null } }>(`/tenant/users/${u.id}/resend-invite`, { method: "POST" })).invitation), false); }}>Resend</Button>}
                  {u.role === "client_viewer" && !u.extra_permissions.includes("cameras.manage") &&
                    <Button variant="ghost" onClick={() => setAccess(u)} aria-label={`Camera access for ${u.full_name}`} title="Camera access"><Camera className="size-4" /></Button>}
                  {u.id !== me.user.id && <>
                    <Button variant="ghost" onClick={() => openDialog(u)} aria-label={`Edit ${u.full_name}`}><Pencil className="size-4" /></Button>
                    <Button variant="ghost" onClick={() => { setFormError(null); setRemoving(u); }} aria-label={`Remove ${u.full_name}`}><Trash2 className="size-4 text-critical" /></Button>
                  </>}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Modal open={dialog !== null} onClose={() => setDialog(null)} title={editing ? `Edit ${editing.full_name}` : "Invite user"}>
        {invite ? (
          <div className="space-y-4"><InviteResult invitation={invite} /><div className="flex justify-end"><Button variant="secondary" onClick={() => setDialog(null)}>Done</Button></div></div>
        ) : (
          <form key={editing?.id ?? "invite"} className="space-y-4" onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            if (editing) {
              void run(() => api(`/tenant/users/${editing.id}`, { method: "PATCH", body: {
                fullName: f.get("fullName"), role, status: editing.status === "invited" ? undefined : f.get("status"), extraPermissions: role === "client_viewer" ? perms(f) : [] } }));
            } else {
              void run(async () => setInvite((await api<{ invitation: { emailed: boolean; link: string | null } }>("/tenant/users", { method: "POST", body: {
                fullName: f.get("fullName"), email: f.get("email"), phone: f.get("phone"), role, extraPermissions: role === "client_viewer" ? perms(f) : [] } })).invitation), false);
            }
          }}>
            {formError && <Alert tone="critical">{formError}</Alert>}
            <Field label="Full name"><Input name="fullName" required defaultValue={editing?.full_name} /></Field>
            {!editing && <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Email"><Input name="email" type="email" required /></Field>
              <Field label="Phone (optional)"><Input name="phone" /></Field>
            </div>}
            <Field label="Role">
              <Select value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
                <option value="client_viewer">Viewer: read-only</option>
                <option value="client_admin">Client Admin: full company access</option>
              </Select>
            </Field>
            {editing && editing.status !== "invited" && (
              <Field label="Status"><Select name="status" defaultValue={editing.status}><option value="active">Active</option><option value="disabled">Disabled (cannot sign in)</option></Select></Field>
            )}
            {role === "client_viewer" && (
              <fieldset>
                <legend className="mb-2 text-xs font-medium text-ink-200">Additional permissions for this viewer</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {data.grantablePermissions.map((p) => (
                    <label key={p} className="flex items-center gap-2 text-sm text-ink-200">
                      <input type="checkbox" name={`perm:${p}`} defaultChecked={editing?.extra_permissions.includes(p)} /> {PERM_LABEL[p] ?? p}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setDialog(null)}>Cancel</Button>
              <Button disabled={busy}>{editing ? "Save changes" : "Send invitation"}</Button></div>
          </form>
        )}
      </Modal>

      <Modal open={resetting !== null} onClose={() => setResetting(null)} title="Reset two-factor sign-in">
        <div className="space-y-4">
          {formError && <Alert tone="critical">{formError}</Alert>}
          <p className="text-sm text-ink-200">Use this when <b className="text-white">{resetting?.full_name}</b> has lost their phone and their recovery codes.
            Two-factor sign-in is turned off for them, they are signed out everywhere and get an email. If your company requires two-factor sign-in, they must set it up again at their next sign-in.</p>
          <p className="text-xs text-ink-400">Check it is really them (for example by phone) before resetting.</p>
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setResetting(null)}>Cancel</Button>
            <Button variant="danger" disabled={busy} onClick={() => resetting && run(async () => { await api(`/tenant/users/${resetting.id}/2fa/reset`, { method: "POST" }); setResetting(null); }, false)}>Reset two-factor</Button></div>
        </div>
      </Modal>

      {access && <CameraAccessModal user={access} onClose={() => setAccess(null)} />}

      <Modal open={removing !== null} onClose={() => setRemoving(null)} title="Remove user">
        <div className="space-y-4">
          {formError && <Alert tone="critical">{formError}</Alert>}
          <p className="text-sm text-ink-200">Remove <b className="text-white">{removing?.full_name}</b>? They will be signed out and lose access immediately.</p>
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setRemoving(null)}>Cancel</Button>
            <Button variant="danger" disabled={busy} onClick={() => removing && run(() => api(`/tenant/users/${removing.id}`, { method: "DELETE" }))}>Remove user</Button></div>
        </div>
      </Modal>
    </>
  );
}
