"use client";
import Link from "next/link";
import { useState } from "react";
import { Crown, KeyRound, Lock, ShieldAlert, ShieldCheck } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { dateTime, num, relative } from "@/lib/format";
import { Alert, Badge, Card, CardHeader, EmptyState, PageHeader, Select, Spinner, Stat, Table, Td, Th } from "@/components/ui";
import { SessionsCard } from "@/components/SessionsCard";

type Security = {
  counts: { failed_24h: number; failed_7d: number; ok_7d: number; failed_ips_7d: number }; locked: number; mail: boolean;
  admins: { id: string; full_name: string; email: string; status: string; totp_enabled: boolean; last_login_at: string | null; is_owner: boolean }[];
  clientAdmins: { total: number; with_2fa: number };
  attempts: { id: string; email: string; ip: string | null; success: boolean; reason: string; created_at: string }[];
};
const REASON: Record<string, string> = {
  bad_password: "Wrong password", unknown_email: "No account with this email", locked: "Account was locked", bad_2fa_code: "Wrong phone code", bad_action_code: "Wrong code while confirming an action", tenant_suspended: "Company is suspended",
  ok: "Password only", ok_2fa: "Password and phone code", ok_recovery_code: "Password and recovery code", "status:invited": "Invitation not accepted yet", "status:disabled": "Account is switched off",
};

export default function SecurityPage() {
  const [show, setShow] = useState<"failed" | "all">("failed");
  const { data: d, error } = useApi<Security>(`/platform/security?show=${show}`);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!d) return <Spinner />;
  const live = d.admins.filter((a) => a.status === "active"), owner = live.find((a) => a.is_owner), missing = d.clientAdmins.total - d.clientAdmins.with_2fa;
  const checks: { ok: boolean; text: string; fix?: string }[] = [
    { ok: !!owner, text: owner ? `Only ${owner.full_name} can create clients` : "No platform owner is set, so nobody can create clients", fix: "Run the create-super-admin command on the server." },
    { ok: live.length === 1, text: live.length === 1 ? "One Super Admin account" : `${live.length} Super Admin accounts are active`, fix: "Keep one: run create-super-admin with --replace on the server." },
    { ok: live.every((a) => a.totp_enabled), text: live.every((a) => a.totp_enabled) ? "Super Admin sign-in needs a phone code" : "A Super Admin has no phone code" , fix: "It is asked for at the next sign-in." },
    { ok: d.mail, text: d.mail ? "Warning emails can be sent" : "Email is not set up, so warnings are not sent", fix: "Set the mail settings on the server." },
    { ok: missing === 0, text: missing ? `${missing} of ${d.clientAdmins.total} client administrators sign in with a password only` : "Every client administrator uses a phone code", fix: "Ask them to turn on two-factor sign-in in Settings." },
  ];
  return (
    <>
      <PageHeader title="Security" description="Who can enter, who tried, and what needs attention." />
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat label="Failed sign-ins, 24 hours" value={num(d.counts.failed_24h)} icon={<ShieldAlert className="size-4" />} tone={d.counts.failed_24h > 20 ? "critical" : undefined} sub={`${num(d.counts.failed_7d)} in 7 days`} />
        <Stat label="Addresses they came from" value={num(d.counts.failed_ips_7d)} sub="different IPs in 7 days" />
        <Stat label="Successful sign-ins" value={num(d.counts.ok_7d)} icon={<KeyRound className="size-4" />} sub="in 7 days" />
        <Stat label="Locked accounts" value={num(d.locked)} icon={<Lock className="size-4" />} tone={d.locked ? "critical" : undefined} sub="after too many wrong tries" />
      </div>

      <div className="mt-4 grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Security checks" description="Read from this server now. This is not a certification." />
          <ul className="divide-y divide-ink-700/60">
            {checks.map((c) => (
              <li key={c.text} className="flex gap-3 px-5 py-3">
                {c.ok ? <ShieldCheck className="mt-0.5 size-5 shrink-0 text-good" aria-label="Good" /> : <ShieldAlert className="mt-0.5 size-5 shrink-0 text-warning" aria-label="Needs attention" />}
                <div className="text-sm text-ink-100">{c.text}{!c.ok && c.fix && <div className="text-xs text-ink-400">{c.fix}</div>}</div>
              </li>
            ))}
          </ul>
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader title="Super Admin accounts" description="Only the owner can create clients, and each time a phone code is needed." />
            <ul className="divide-y divide-ink-700/60">
              {live.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3">
                  <div className="min-w-0 flex-1 basis-40"><div className="truncate text-sm text-ink-100">{a.full_name}</div><div className="truncate text-xs text-ink-400">{a.email} · {a.last_login_at ? `signed in ${relative(a.last_login_at)}` : "never signed in"}</div></div>
                  {a.is_owner && <Badge tone="accent"><Crown className="size-3" aria-hidden /> Owner</Badge>}
                  <Badge tone={a.totp_enabled ? "good" : "critical"} dot>{a.totp_enabled ? "Phone code on" : "No phone code"}</Badge>
                </li>
              ))}
            </ul>
            {d.admins.length > live.length && <p className="border-t border-ink-700 px-5 py-3 text-xs text-ink-400">{d.admins.length - live.length} old account{d.admins.length - live.length === 1 ? " is" : "s are"} switched off and cannot sign in.</p>}
          </Card>
          <SessionsCard />
        </div>
      </div>

      <Card className="mt-4">
        <CardHeader title="Sign-in attempts" description="Every company, newest first (up to 100). Passwords are never stored."
          action={<Select aria-label="Which attempts" className="!w-auto" value={show} onChange={(e) => setShow(e.target.value as "failed" | "all")}><option value="failed">Failed only</option><option value="all">All</option></Select>} />
        {d.attempts.length === 0 ? <EmptyState title="No failed sign-ins" /> : (
          <Table stack>
            <thead><tr><Th>Email typed</Th><Th>Result</Th><Th>Reason</Th><Th>IP address</Th><Th>Time</Th></tr></thead>
            <tbody>
              {d.attempts.map((a) => (
                <tr key={a.id}>
                  <Td className="break-all text-ink-100">{a.email}</Td>
                  <Td label="Result"><Badge tone={a.success ? "good" : "critical"} dot>{a.success ? "Signed in" : "Refused"}</Badge></Td>
                  <Td label="Reason">{REASON[a.reason] ?? a.reason}</Td>
                  <Td label="IP address" className="font-mono text-xs">{a.ip ?? "—"}</Td>
                  <Td label="Time" className="whitespace-nowrap">{dateTime(a.created_at)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <p className="border-t border-ink-700 px-5 py-3 text-xs text-ink-400">Everything people change is in the <Link href="/admin/audit" className="text-accent-300 hover:text-strong">audit log</Link>.</p>
      </Card>
    </>
  );
}
