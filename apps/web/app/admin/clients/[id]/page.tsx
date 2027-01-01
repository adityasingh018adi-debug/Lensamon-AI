"use client";
import { roleName } from "@/lib/roles";
import Link from "next/link";
import { use, useState } from "react";
import { ArrowLeft, CalendarPlus, Pencil, RotateCcw, ShieldOff, ShieldCheck, Trash2, UserPlus } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { bytes, date, dateTime, humanize, num, relative, rupees } from "@/lib/format";
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, PageHeader, Spinner, SubscriptionBadge, Table, Td, Th, Textarea } from "@/components/ui";
import { InviteResult, SubscriptionFields, toSubscriptionBody, type Plan } from "../CreateClientModal";
import { RenewPlan } from "../RenewPlan";
import { RecordPayment } from "./RecordPayment";

type Detail = {
  tenant: Record<string, string | null> & { id: string; name: string; slug: string; status: string; deleted_at: string | null; purge_after: string | null; suspended_reason: string | null };
  subscription: null | { plan_name: string; plan_code: string; effective_status: string; billing_cycle: string; camera_limit: number; extra_cameras: number; total_camera_limit: number; price_paise: number; current_period_start: string; current_period_end: string; trial_ends_at: string | null; notes: string | null };
  history: { id: string; plan_name: string; status: string; billing_cycle: string; price_paise: number; current_period_start: string; current_period_end: string; created_at: string }[];
  users: { id: string; email: string; full_name: string; role: string; status: string; last_login_at: string | null; totp_enabled: boolean; is_owner: boolean; position: string | null }[];
  usage: { branches: number; cameras: number; cameras_online: number; cameras_ai: number; ai_events_30d: number; storage_bytes: number };
  payments: { id: string; amount_paise: number; status: string; method: string | null; captured_at: string | null; created_at: string }[];
};

type Dialog = null | "edit" | "suspend" | "delete" | "plan" | "extend" | "invite";

export default function ClientDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi<Detail>(`/platform/tenants/${id}`);
  const { data: plans } = useApi<{ plans: Plan[] }>("/platform/plans");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [invite, setInvite] = useState<{ emailed: boolean; link: string | null } | null>(null);
  const [sub, setSub] = useState({ planCode: "starter", billingCycle: "monthly", mode: "active", cameraLimit: "", pricePaise: "", trialDays: "" });

  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const t = data.tenant;
  const s = data.subscription;
  const deleted = !!t.deleted_at;

  const open = (d: Dialog) => { setFormError(null); setInvite(null); setDialog(d); if (d === "plan" && s) setSub({ ...sub, planCode: s.plan_code, billingCycle: s.billing_cycle === "custom" ? "monthly" : s.billing_cycle }); };
  async function run(fn: () => Promise<unknown>, keepOpen = false) {
    setBusy(true);
    setFormError(null);
    try {
      await fn();
      if (!keepOpen) setDialog(null);
      await reload();
    } catch (e) {
      setFormError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const form = (e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>; };

  return (
    <>
      <Link href="/admin/clients" className="mb-4 inline-flex items-center gap-1.5 text-xs text-ink-300 hover:text-strong"><ArrowLeft className="size-3.5" /> All clients</Link>
      <PageHeader
        title={t.name}
        description={<span className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{t.slug}</span>
          {deleted ? <Badge tone="critical">Deleted · restorable until {date(t.purge_after)}</Badge> : t.status === "active" ? <Badge tone="good" dot>Account active</Badge> : <Badge tone="critical" dot>Suspended{t.suspended_reason ? `: ${t.suspended_reason}` : ""}</Badge>}
          <SubscriptionBadge status={s?.effective_status} /></span>}
        actions={deleted ? (
          <Button onClick={() => run(() => api(`/platform/tenants/${id}/restore`, { method: "POST" }))} disabled={busy}><RotateCcw className="size-4" /> Restore</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={() => open("edit")}><Pencil className="size-4" /> Edit</Button>
            {t.status === "active"
              ? <Button variant="secondary" onClick={() => open("suspend")}><ShieldOff className="size-4" /> Suspend</Button>
              : <Button variant="secondary" onClick={() => run(() => api(`/platform/tenants/${id}/activate`, { method: "POST" }))} disabled={busy}><ShieldCheck className="size-4" /> Activate</Button>}
            <Button variant="ghost" onClick={() => open("delete")} aria-label="Delete client"><Trash2 className="size-4 text-critical" /></Button>
          </>
        )}
      />
      {formError && !dialog && <div className="mb-4"><Alert tone="critical">{formError}</Alert></div>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Subscription" action={!deleted && (
            <div className="flex flex-wrap gap-2 sm:justify-end">
              {s && <RenewPlan tenantId={id} name={t.name} status={s.effective_status} onDone={reload} />}
              {plans && <RecordPayment tenantId={id} plans={plans.plans} onDone={reload} />}
              {s && <Button variant="secondary" onClick={() => open("extend")}><CalendarPlus className="size-4" /> Extend / limits</Button>}
              <Button variant="secondary" onClick={() => open("plan")}>{s ? "Change plan" : "Assign plan"}</Button>
            </div>
          )} />
          {s ? (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 p-5 text-sm sm:grid-cols-3">
              {[
                ["Plan", s.plan_name], ["Status", <SubscriptionBadge key="s" status={s.effective_status} />], ["Billing", humanize(s.billing_cycle)],
                ["Price", s.effective_status === "trialing" ? "Free trial" : rupees(s.price_paise)],
                ["Camera limit", `${s.total_camera_limit}${s.extra_cameras ? ` (${s.camera_limit} + ${s.extra_cameras} extra)` : ""}`],
                ["Cameras used", `${data.usage.cameras} of ${s.total_camera_limit}`],
                ["Period start", date(s.current_period_start)], ["Period end", date(s.current_period_end)], ["Notes", s.notes ?? "—"],
              ].map(([k, v]) => <div key={k as string}><dt className="text-xs text-ink-400">{k}</dt><dd className="mt-1 text-ink-100">{v}</dd></div>)}
            </dl>
          ) : <EmptyState title="No subscription assigned" />}
        </Card>

        <Card>
          <CardHeader title="Usage" />
          <ul className="divide-y divide-ink-700/60 text-sm">
            {[["Branches", num(data.usage.branches)], ["Cameras", `${data.usage.cameras} (${data.usage.cameras_online} online)`], ["AI-enabled cameras", num(data.usage.cameras_ai)],
              ["AI events (30 days)", num(data.usage.ai_events_30d)], ["Evidence storage", bytes(data.usage.storage_bytes)]].map(([k, v]) => (
              <li key={k} className="flex justify-between px-5 py-2.5"><span className="text-ink-300">{k}</span><span className="tabular-nums text-ink-100">{v}</span></li>
            ))}
          </ul>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="Users" action={!deleted && <Button variant="secondary" onClick={() => open("invite")}><UserPlus className="size-4" /> Invite admin</Button>} />
          <Table stack>
            <thead><tr><Th>Name</Th><Th>Role</Th><Th>Status</Th><Th>Two-factor</Th><Th>Last sign-in</Th><Th></Th></tr></thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id}>
                  <Td><div className="text-ink-100">{u.full_name}</div><div className="text-xs text-ink-400">{u.email}</div></Td>
                  <Td label="Role">{u.is_owner ? <Badge tone="accent">Owner</Badge> : roleName(u)}</Td>
                  <Td label="Status"><Badge tone={u.status === "active" ? "good" : u.status === "invited" ? "accent" : "neutral"}>{humanize(u.status)}</Badge></Td>
                  <Td label="Two-factor">{u.totp_enabled ? <Badge tone="good">On</Badge> : <span className="text-xs text-ink-400">Off</span>}</Td>
                  <Td label="Last sign-in">{relative(u.last_login_at)}</Td>
                  <Td className="whitespace-nowrap text-right">{u.totp_enabled && !deleted && (
                    <Button variant="ghost" title="Reset two-factor (lost phone)" onClick={() => {
                      if (window.confirm(`Reset two-factor sign-in for ${u.full_name}? Verify their identity first. They will be signed out and emailed.`)) {
                        void run(() => api(`/platform/tenants/${id}/users/${u.id}/2fa/reset`, { method: "POST" }));
                      }
                    }}>Reset 2FA</Button>
                  )}{u.status === "invited" && !deleted && (
                    <Button variant="ghost" onClick={() => { setInvite(null); setDialog("invite"); void run(async () => setInvite((await api<{ invitation: { emailed: boolean; link: string | null } }>(`/platform/tenants/${id}/invitations`, { method: "POST", body: { userId: u.id } })).invitation), true); }}>Resend invite</Button>
                  )}{u.role === "client_admin" && u.status === "active" && !u.is_owner && !deleted && (
                    <Button variant="ghost" title="Use when the owner has left the company" onClick={() => {
                      if (window.confirm(`Make ${u.full_name} the owner of ${t.name}? Check first that the company asked for this. The current owner stays a Client Admin.`)) {
                        void run(() => api(`/platform/tenants/${id}/users/${u.id}/make-owner`, { method: "POST" }));
                      }
                    }}>Make owner</Button>
                  )}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>

        <Card>
          <CardHeader title="Company details" />
          <dl className="space-y-3 p-5 text-sm">
            {[["Legal name", t.legal_name], ["GSTIN", t.gstin], ["Contact", t.contact_name], ["Email", t.contact_email], ["Phone", t.contact_phone],
              ["Location", [t.city, t.state].filter(Boolean).join(", ") || null], ["Client since", date(t.created_at)], ["Internal notes", t.notes]].map(([k, v]) => (
              <div key={k as string} className="flex justify-between gap-4"><dt className="text-ink-400">{k}</dt><dd className="text-right text-ink-100">{v || "—"}</dd></div>
            ))}
          </dl>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="Subscription history" />
          <Table stack>
            <thead><tr><Th>Plan</Th><Th>Status</Th><Th>Cycle</Th><Th>Price</Th><Th>Period</Th></tr></thead>
            <tbody>
              {data.history.map((h) => (
                <tr key={h.id}><Td>{h.plan_name}</Td><Td label="Status">{humanize(h.status)}</Td><Td label="Cycle">{humanize(h.billing_cycle)}</Td><Td label="Price">{rupees(h.price_paise)}</Td>
                  <Td label="Period">{date(h.current_period_start)} – {date(h.current_period_end)}</Td></tr>
              ))}
            </tbody>
          </Table>
        </Card>

        <Card>
          <CardHeader title="Payments" description="Razorpay payments and payments recorded manually. Invoices are on the Billing page." />
          {data.payments.length === 0 ? <EmptyState title="No payments recorded" /> : (
            <ul className="divide-y divide-ink-700/60 text-sm">
              {data.payments.map((p) => <li key={p.id} className="flex justify-between px-5 py-2.5"><span>{dateTime(p.captured_at ?? p.created_at)}</span><span>{rupees(p.amount_paise)} · {p.status}</span></li>)}
            </ul>
          )}
        </Card>
      </div>

      {/* ---------------- dialogs ---------------- */}
      <Modal open={dialog === "edit"} onClose={() => setDialog(null)} title="Edit client" width="max-w-2xl">
        <form className="space-y-4" onSubmit={(e) => { const f = form(e); void run(() => api(`/platform/tenants/${id}`, { method: "PATCH", body: f })); }}>
          {formError && <Alert tone="critical">{formError}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {([["name", "Company name"], ["legalName", "Legal name", "legal_name"], ["gstin", "GSTIN"], ["contactName", "Contact name", "contact_name"], ["contactEmail", "Contact email", "contact_email"],
              ["contactPhone", "Phone", "contact_phone"], ["addressLine", "Address", "address_line"], ["city", "City"], ["state", "State"], ["pincode", "PIN code"]] as const).map(([k, label, col]) => (
              <Field key={k} label={label}><Input name={k} defaultValue={t[(col ?? k) as string] ?? ""} required={k === "name"} /></Field>
            ))}
          </div>
          <Field label="Internal notes (never shown to the client)"><Textarea name="notes" rows={3} defaultValue={t.notes ?? ""} /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setDialog(null)}>Cancel</Button><Button disabled={busy}>Save</Button></div>
        </form>
      </Modal>

      <Modal open={dialog === "suspend"} onClose={() => setDialog(null)} title="Suspend client">
        <form className="space-y-4" onSubmit={(e) => { const f = form(e); void run(() => api(`/platform/tenants/${id}/suspend`, { method: "POST", body: { reason: f.reason } })); }}>
          {formError && <Alert tone="critical">{formError}</Alert>}
          <p className="text-sm text-ink-200">All of {t.name}&apos;s users will be signed out immediately and unable to sign in. Their data is kept.</p>
          <Field label="Reason (recorded in the audit log)"><Input name="reason" required minLength={3} placeholder="e.g. Payment overdue" /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setDialog(null)}>Cancel</Button><Button variant="danger" disabled={busy}>Suspend client</Button></div>
        </form>
      </Modal>

      <Modal open={dialog === "delete"} onClose={() => setDialog(null)} title="Delete client">
        <form className="space-y-4" onSubmit={(e) => { const f = form(e); void run(() => api(`/platform/tenants/${id}/delete`, { method: "POST", body: { confirmSlug: f.confirmSlug } })); }}>
          {formError && <Alert tone="critical">{formError}</Alert>}
          <Alert tone="warning">The client is signed out and hidden. Data is kept and can be restored during the restore window set in Platform settings, then permanently deleted.</Alert>
          <Field label={`Type the client ID "${t.slug}" to confirm`}><Input name="confirmSlug" required autoComplete="off" className="font-mono" /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setDialog(null)}>Cancel</Button><Button variant="danger" disabled={busy}>Delete client</Button></div>
        </form>
      </Modal>

      <Modal open={dialog === "plan"} onClose={() => setDialog(null)} title={s ? "Change plan" : "Assign plan"} width="max-w-2xl">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/platform/tenants/${id}/subscription`, { method: "PUT", body: toSubscriptionBody(sub) })); }}>
          {formError && <Alert tone="critical">{formError}</Alert>}
          {s && <p className="text-sm text-ink-300">The current subscription will be closed and a new one started today. History is kept.</p>}
          {plans && <SubscriptionFields plans={plans.plans} value={sub} onChange={setSub} />}
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setDialog(null)}>Cancel</Button><Button disabled={busy}>Save subscription</Button></div>
        </form>
      </Modal>

      <Modal open={dialog === "extend"} onClose={() => setDialog(null)} title="Extend subscription / change limits">
        <form className="space-y-4" onSubmit={(e) => {
          const f = form(e);
          const body: Record<string, unknown> = {};
          if (f.extendDays) body.extendDays = Number(f.extendDays);
          if (f.cameraLimit) body.cameraLimit = Number(f.cameraLimit);
          if (f.extraCameras !== "") body.extraCameras = Number(f.extraCameras);
          if (f.notes) body.notes = f.notes;
          void run(() => api(`/platform/tenants/${id}/subscription`, { method: "PATCH", body }));
        }}>
          {formError && <Alert tone="critical">{formError}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Extend by (days)"><Input name="extendDays" type="number" min={1} max={3650} placeholder="30" /></Field>
            <Field label="Base camera limit"><Input name="cameraLimit" type="number" min={0} defaultValue={s?.camera_limit} /></Field>
            <Field label="Extra cameras"><Input name="extraCameras" type="number" min={0} defaultValue={s?.extra_cameras} /></Field>
          </div>
          <Field label="Note (optional)"><Input name="notes" maxLength={1000} /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setDialog(null)}>Cancel</Button><Button disabled={busy}>Save</Button></div>
        </form>
      </Modal>

      <Modal open={dialog === "invite"} onClose={() => setDialog(null)} title="Invitation">
        {invite ? (
          <div className="space-y-4"><InviteResult invitation={invite} /><div className="flex justify-end"><Button variant="secondary" onClick={() => setDialog(null)}>Done</Button></div></div>
        ) : busy ? <Spinner /> : (
          <form className="space-y-4" onSubmit={(e) => { const f = form(e); void run(async () => setInvite((await api<{ invitation: { emailed: boolean; link: string | null } }>(`/platform/tenants/${id}/invitations`, { method: "POST", body: { fullName: f.fullName, email: f.email } })).invitation), true); }}>
            {formError && <Alert tone="critical">{formError}</Alert>}
            <p className="text-sm text-ink-300">Invite an additional Client Admin for {t.name}.</p>
            <Field label="Full name"><Input name="fullName" required /></Field>
            <Field label="Email"><Input name="email" type="email" required /></Field>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setDialog(null)}>Cancel</Button><Button disabled={busy}>Send invitation</Button></div>
          </form>
        )}
      </Modal>
    </>
  );
}
