"use client";
import { useState } from "react";
import Link from "next/link";
import { Download, ShieldCheck, Trash2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { useSession } from "@/lib/session";
import { dateTime } from "@/lib/format";
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Modal, PageHeader, Spinner, Textarea } from "@/components/ui";

type Privacy = {
  company: string;
  require2fa: boolean;
  users: { active: number; with_2fa: number };
  deletionRequest: { id: string; ticket_no: number; status: string; created_at: string } | null;
  retention: Record<"aiEventDays" | "snapshotDays" | "healthCheckDays" | "notificationDays" | "auditLogDays" | "removedUserAnonymiseDays" | "restoreWindowDays" | "afterExpiryDays", number>;
};

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

export default function PrivacyPage() {
  const { me, refresh } = useSession();
  const { data, error, reload } = useApi<Privacy>("/tenant/privacy");
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [delError, setDelError] = useState<string | null>(null);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  const r = data.retention;

  async function setPolicy(require2fa: boolean) {
    setBusy(true);
    setMsg(null);
    try {
      const out = await api<{ require2fa: boolean; usersWithout2fa: number }>("/tenant/security", { method: "PUT", body: { require2fa } });
      setMsg({ tone: "good", text: out.require2fa
        ? `Two-factor sign-in is now required. ${out.usersWithout2fa} active user(s) without it must set it up before they can continue.`
        : "Two-factor sign-in is now optional for your users." });
      await Promise.all([reload(), refresh()]);
    } catch (e) { setMsg({ tone: "critical", text: errorMessage(e) }); } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader title="Privacy and data" description="Security policy, how long your data is kept, data export and account deletion." />
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Two-factor sign-in for your company"
            action={data.require2fa ? <Badge tone="good" dot>Required</Badge> : <Badge dot>Optional</Badge>} />
          <div className="space-y-3 p-5 text-sm">
            <p className="text-ink-200">{data.users.with_2fa} of {data.users.active} active users have two-factor sign-in on.</p>
            <p className="text-ink-300">When required, users without it can only set it up until they do. You can reset it for a user who lost their phone in <Link className="text-accent-300 hover:text-accent-400" href="/app/users">Users &amp; access</Link>.</p>
            {!me.security.totpEnabled && !data.require2fa && <Alert tone="warning">Turn on two-factor sign-in for your own account first, in <Link className="underline" href="/app/settings">Settings</Link>.</Alert>}
            {data.require2fa
              ? <Button variant="secondary" disabled={busy} onClick={() => void setPolicy(false)}>Make optional</Button>
              : <Button disabled={busy || !me.security.totpEnabled} onClick={() => void setPolicy(true)}><ShieldCheck className="size-4" aria-hidden /> Require for all users</Button>}
          </div>
        </Card>

        <Card>
          <CardHeader title="Download your company's data" description="All your company's records as JSON files in a ZIP: cameras, alerts, AI events, reports data, users, support tickets, invoices and the activity log." />
          <div className="space-y-3 p-5 text-sm">
            <p className="text-ink-300">Passwords, two-factor secrets and camera passwords are never included. Snapshot images are not included. At most 3 downloads an hour; each one is recorded in the activity log.</p>
            <a href="/api/tenant/privacy/export" download className="inline-flex items-center gap-2 rounded-lg bg-accent-500 px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-600">
              <Download className="size-4" aria-hidden /> Download company data (ZIP)
            </a>
          </div>
        </Card>

        <Card>
          <CardHeader title="How long data is kept" description="Set by Lensmon AI for all clients." />
          <dl className="divide-y divide-ink-700/60 text-sm">
            {([
              ["Raw camera health checks", days(r.healthCheckDays)],
              ["AI detection events", days(r.aiEventDays)],
              ["Alert snapshots (images)", days(r.snapshotDays)],
              ["Alerts and daily report summaries", "While your account is active"],
              ["Notifications (emails, in-app messages)", days(r.notificationDays)],
              ["Activity (audit) log", days(r.auditLogDays)],
              ["Removed users' name and email", `Anonymised after ${days(r.removedUserAnonymiseDays)}`],
              ["After the company account is deleted", `Restorable for ${days(r.restoreWindowDays)}, then erased`],
              ["Invoices and payment records", "Kept as required by tax law, also after deletion"],
            ] as const).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 px-5 py-2.5"><dt className="text-ink-300">{k}</dt><dd className="text-right text-ink-100">{v}</dd></div>
            ))}
          </dl>
        </Card>

        <Card>
          <CardHeader title="Delete your company account" />
          <div className="space-y-3 p-5 text-sm">
            {data.deletionRequest ? (
              <Alert tone="warning">Deletion requested on {dateTime(data.deletionRequest.created_at)}: <Link className="underline" href={`/app/support/${data.deletionRequest.id}`}>ticket #{data.deletionRequest.ticket_no}</Link>. Lensmon AI will contact you to confirm.</Alert>
            ) : (
              <>
                <p className="text-ink-300">Ask Lensmon AI to delete this company account and its data. We confirm with you first. After deletion, the account can be restored for {days(r.restoreWindowDays)}; then cameras, alerts, AI events, snapshots, users and tickets are erased. Download your data first if you need it.</p>
                <Button variant="danger" onClick={() => { setDelError(null); setDeleting(true); }}><Trash2 className="size-4" aria-hidden /> Request deletion</Button>
              </>
            )}
          </div>
        </Card>
      </div>

      <Modal open={deleting} title="Request company deletion" onClose={() => setDeleting(false)}>
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setBusy(true);
          setDelError(null);
          try {
            await api("/tenant/privacy/deletion-request", { method: "POST", body: { confirmName: f.get("confirmName"), reason: f.get("reason") } });
            setDeleting(false);
            await reload();
          } catch (err) { setDelError(errorMessage(err)); } finally { setBusy(false); }
        }}>
          {delError && <Alert tone="critical">{delError}</Alert>}
          <Field label={`Type the company name to confirm: ${data.company}`}><Input name="confirmName" required autoComplete="off" /></Field>
          <Field label="Reason (optional)"><Textarea name="reason" rows={3} maxLength={2000} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" disabled={busy}>Send deletion request</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
