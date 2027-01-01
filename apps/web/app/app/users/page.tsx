"use client";
import { useState } from "react";
import { Camera, Crown, KeyRound, Pencil, Trash2, UserPlus } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { humanize, relative } from "@/lib/format";
import { roleName } from "@/lib/roles";
import { Alert, Badge, Button, cx, Card, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td, Th } from "@/components/ui";
import { InviteResult } from "@/components/InviteResult";
import { CameraAccessModal } from "./CameraAccessModal";

type U = { id: string; email: string; full_name: string; phone: string | null; role: "client_admin" | "client_viewer"; status: string; extra_permissions: string[]; last_login_at: string | null; totp_enabled: boolean;
  is_owner: boolean; position: Position | null; branch_ids: string[] };
type Position = "location_manager" | "supervisor";
type Kind = "client_admin" | Position | "client_viewer";
const KINDS: { id: Kind; name: string; can: string }[] = [
  { id: "client_admin", name: "Client Admin", can: "Everything in the company: cameras, users, billing and settings." },
  { id: "location_manager", name: "Location Manager", can: "Runs the chosen locations: alerts, checklists, temperatures, photo times and support tickets." },
  { id: "supervisor", name: "Supervisor", can: "Daily work at the chosen locations: handles alerts and fills in checklists. Cannot change the setup." },
  { id: "client_viewer", name: "Viewer", can: "Read-only. You choose the locations, single cameras and any extra permissions." },
];
const kindOf = (u: U): Kind => (u.role === "client_admin" ? "client_admin" : u.position ?? "client_viewer");
const PERM_LABEL: Record<string, string> = { "alerts.manage": "Manage alerts", "cameras.manage": "Configure cameras", "billing.manage": "View billing", "support.manage": "Raise support tickets", "hygiene.record": "Fill in kitchen hygiene", "hygiene.manage": "Set up kitchen hygiene" };

export default function UsersPage() {
  const { me } = useSession();
  const { data, error, reload } = useApi<{ users: U[]; grantablePermissions: string[]; branches: { id: string; name: string }[] }>("/tenant/users");
  const [dialog, setDialog] = useState<null | "invite" | U>(null);
  const [removing, setRemoving] = useState<U | null>(null);
  const [access, setAccess] = useState<U | null>(null);
  const [resetting, setResetting] = useState<U | null>(null);
  const [invite, setInvite] = useState<{ emailed: boolean; link: string | null } | null>(null);
  const [kind, setKind] = useState<Kind>("supervisor");
  const [places, setPlaces] = useState<string[]>([]);
  const [handing, setHanding] = useState<U | null>(null);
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
  const openDialog = (d: "invite" | U) => { setFormError(null); setInvite(null); setKind(d === "invite" ? "supervisor" : kindOf(d)); setPlaces(d === "invite" ? [] : d.branch_ids); setDialog(d); };
  const accessFields = (f: FormData) => (kind === "client_admin" ? { role: "client_admin" } : {
    role: "client_viewer", position: kind === "client_viewer" ? null : kind, branchIds: places,
    ...(kind === "client_viewer" && { extraPermissions: data.grantablePermissions.filter((p) => f.get(`perm:${p}`) === "on") }) });
  const placeNames = (ids: string[]) => data.branches.filter((b) => ids.includes(b.id)).map((b) => b.name);
  const iAmOwner = data.users.some((u) => u.id === me.user.id && u.is_owner);

  return (
    <>
      <PageHeader title="Team and access" description="Give each person only what they need. One owner holds the account; other admins cannot remove them."
        actions={<Button onClick={() => openDialog("invite")}><UserPlus className="size-4" /> Invite user</Button>} />
      <Card>
        <Table stack>
          <thead><tr><Th>User</Th><Th>Role</Th><Th>Can see and do</Th><Th>Status</Th><Th>Two-factor</Th><Th>Last sign-in</Th><Th></Th></tr></thead>
          <tbody>
            {data.users.map((u) => (
              <tr key={u.id}>
                <Td><div className="text-ink-100">{u.full_name}{u.id === me.user.id && <span className="ml-2 text-xs text-ink-400">(you)</span>}</div><div className="text-xs text-ink-400">{u.email}</div></Td>
                <Td label="Role" className="whitespace-nowrap"><Badge tone={u.role === "client_admin" ? "accent" : "neutral"}>{u.is_owner && <Crown className="mr-1 inline size-3" aria-hidden />}{roleName(u)}</Badge></Td>
                <Td label="Can see and do" className="min-w-52 text-xs"><div className="text-ink-100">{u.role === "client_admin" ? "All locations" : placeNames(u.branch_ids).join(", ") || "Chosen cameras only"}</div>
                  {u.role === "client_viewer" && <div className="mt-0.5 text-ink-400">{u.extra_permissions.length ? u.extra_permissions.map((p) => PERM_LABEL[p] ?? p).join(", ") : "Read-only"}</div>}</Td>
                <Td label="Status"><Badge tone={u.status === "active" ? "good" : u.status === "invited" ? "accent" : "neutral"} dot>{humanize(u.status)}</Badge></Td>
                <Td label="Two-factor">{u.totp_enabled ? <Badge tone="good">On</Badge> : <span className="text-xs text-ink-400">Off</span>}</Td>
                <Td label="Last sign-in">{relative(u.last_login_at)}</Td>
                <Td className="whitespace-nowrap text-right">
                  {iAmOwner && u.role === "client_admin" && u.status === "active" && !u.is_owner &&
                    <Button variant="ghost" onClick={() => { setFormError(null); setHanding(u); }} aria-label={`Make ${u.full_name} the owner`} title="Make owner"><Crown className="size-4" /></Button>}
                  {u.totp_enabled && u.id !== me.user.id && !u.is_owner &&
                    <Button variant="ghost" onClick={() => { setFormError(null); setResetting(u); }} aria-label={`Reset two-factor for ${u.full_name}`} title="Reset two-factor (lost phone)"><KeyRound className="size-4" /></Button>}
                  {u.status === "invited" && <Button variant="ghost" onClick={() => { openDialog("invite"); void run(async () => setInvite((await api<{ invitation: { emailed: boolean; link: string | null } }>(`/tenant/users/${u.id}/resend-invite`, { method: "POST" })).invitation), false); }}>Resend</Button>}
                  {u.role === "client_viewer" && !u.extra_permissions.includes("cameras.manage") &&
                    <Button variant="ghost" onClick={() => setAccess(u)} aria-label={`Camera access for ${u.full_name}`} title="Camera access"><Camera className="size-4" /></Button>}
                  {u.id !== me.user.id && !u.is_owner && <>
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
                fullName: f.get("fullName"), status: editing.status === "invited" ? undefined : f.get("status"), ...accessFields(f) } }));
            } else {
              void run(async () => setInvite((await api<{ invitation: { emailed: boolean; link: string | null } }>("/tenant/users", { method: "POST", body: {
                fullName: f.get("fullName"), email: f.get("email"), phone: f.get("phone"), ...accessFields(f) } })).invitation), false);
            }
          }}>
            {formError && <Alert tone="critical">{formError}</Alert>}
            <Field label="Full name"><Input name="fullName" required defaultValue={editing?.full_name} /></Field>
            {!editing && <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Email"><Input name="email" type="email" required /></Field>
              <Field label="Phone (optional)"><Input name="phone" /></Field>
            </div>}
            <fieldset>
              <legend className="mb-2 text-xs font-medium text-ink-200">Role</legend>
              <div className="grid gap-2">
                {KINDS.map((k) => (
                  <label key={k.id} className={cx("flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5", kind === k.id ? "border-accent-500 bg-accent-500/10" : "border-ink-700 hover:border-ink-500")}>
                    <input type="radio" name="kind" className="mt-1" checked={kind === k.id} onChange={() => setKind(k.id)} />
                    <span className="min-w-0"><span className="block text-sm font-medium text-strong">{k.name}</span><span className="block text-xs text-ink-300">{k.can}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
            {kind !== "client_admin" && (
              <fieldset>
                <legend className="mb-1 text-xs font-medium text-ink-200">Locations{kind === "client_viewer" && " (optional)"}</legend>
                <p className="mb-2 text-xs text-ink-400">Includes every camera at the location, also cameras you add later.</p>
                {!data.branches.length ? <p className="text-sm text-ink-300">Add a location first, under Locations.</p> : (
                  <div className="grid max-h-44 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
                    {data.branches.map((b) => (
                      <label key={b.id} className="flex min-h-9 items-center gap-2 text-sm text-ink-100">
                        <input type="checkbox" checked={places.includes(b.id)} onChange={(e) => setPlaces((l) => (e.target.checked ? [...l, b.id] : l.filter((x) => x !== b.id)))} /> {b.name}
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            )}
            {editing && editing.status !== "invited" && (
              <Field label="Status"><Select name="status" defaultValue={editing.status}><option value="active">Active</option><option value="disabled">Disabled (cannot sign in)</option></Select></Field>
            )}
            {kind === "client_viewer" && (
              <fieldset>
                <legend className="mb-2 text-xs font-medium text-ink-200">Extra permissions for this viewer</legend>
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
              <Button disabled={busy || ((kind === "location_manager" || kind === "supervisor") && !places.length)}>{editing ? "Save changes" : "Send invitation"}</Button></div>
          </form>
        )}
      </Modal>

      <Modal open={resetting !== null} onClose={() => setResetting(null)} title="Reset two-factor sign-in">
        <div className="space-y-4">
          {formError && <Alert tone="critical">{formError}</Alert>}
          <p className="text-sm text-ink-200">Use this when <b className="text-strong">{resetting?.full_name}</b> has lost their phone and their recovery codes.
            Two-factor sign-in is turned off for them, they are signed out everywhere and get an email. If your company requires two-factor sign-in, they must set it up again at their next sign-in.</p>
          <p className="text-xs text-ink-400">Check it is really them (for example by phone) before resetting.</p>
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setResetting(null)}>Cancel</Button>
            <Button variant="danger" disabled={busy} onClick={() => resetting && run(async () => { await api(`/tenant/users/${resetting.id}/2fa/reset`, { method: "POST" }); setResetting(null); }, false)}>Reset two-factor</Button></div>
        </div>
      </Modal>

      {access && <CameraAccessModal user={access} locations={placeNames(access.branch_ids)} onClose={() => setAccess(null)} />}

      <Modal open={handing !== null} onClose={() => setHanding(null)} title="Hand over the account">
        <form className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          const password = new FormData(e.currentTarget).get("password");
          if (handing) void run(async () => { await api(`/tenant/users/${handing.id}/make-owner`, { method: "POST", body: { password } }); setHanding(null); }, false);
        }}>
          {formError && <Alert tone="critical">{formError}</Alert>}
          <p className="text-sm text-ink-200"><b className="text-strong">{handing?.full_name}</b> becomes the owner. You stay a Client Admin, and only the new owner can give the account back.</p>
          <Field label="Your password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setHanding(null)}>Cancel</Button><Button disabled={busy}>Make owner</Button></div>
        </form>
      </Modal>

      <Modal open={removing !== null} onClose={() => setRemoving(null)} title="Remove user">
        <div className="space-y-4">
          {formError && <Alert tone="critical">{formError}</Alert>}
          <p className="text-sm text-ink-200">Remove <b className="text-strong">{removing?.full_name}</b>? They will be signed out and lose access immediately.</p>
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setRemoving(null)}>Cancel</Button>
            <Button variant="danger" disabled={busy} onClick={() => removing && run(() => api(`/tenant/users/${removing.id}`, { method: "DELETE" }))}>Remove user</Button></div>
        </div>
      </Modal>
    </>
  );
}
