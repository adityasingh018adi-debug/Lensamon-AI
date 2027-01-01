"use client";
import { useEffect } from "react";
import { Activity, Database, HardDrive, Server } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { bytes, dateTime, num, relative } from "@/lib/format";
import { Alert, Badge, Card, CardHeader, EmptyState, PageHeader, Spinner, Stat, Table, Td, Th } from "@/components/ui";

type Status = {
  release: string; environment: string; startedAt: string; node: string; storageDriver: "db" | "s3";
  errorReporting: boolean; metricsEndpoint: boolean;
  checks: Record<string, string>;
  database: { bytes: string; version: string; migrations: { applied: number; latest: string | null };
    largestTables: { name: string; bytes: string; approx_rows: string }[] };
  evidence: { storage: string; objects: number; bytes: string }[];
  storageDeletions: { waiting: number; failing: number };
  emails: { pending: number; failed: number };
  queues: { name: string; label: string; everySec: number; lastSuccessAt: string | null; status: "ok" | "late" | "never" | "unknown" }[];
};

const CHECK_LABELS: Record<string, string> = {
  database: "Database", redis: "Redis (queue & rate limits)", media_gateway: "Video gateway (MediaMTX)",
  ai_service: "AI inference service", object_storage: "Object storage (evidence)", email: "Email delivery (SMTP)",
};
function checkBadge(v: string | undefined) {
  const tone = v === "ok" ? "good" : v === "down" ? "critical" : "neutral";
  const text = v === undefined ? "Checking" : v === "ok" ? "Healthy" : v === "down" ? "Down" : v === "unknown" ? "On (not checked)" : "Not set up";
  return <Badge tone={tone} dot>{text}</Badge>;
}
const QUEUE_TEXT = { ok: "On schedule", late: "Late", never: "No run yet", unknown: "Unknown (no Redis)" } as const;

export default function SystemStatusPage() {
  const { data: s, error, reload } = useApi<Status>("/platform/system");
  useEffect(() => { const t = setInterval(() => void reload(), 30_000); return () => clearInterval(t); }, [reload]);
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!s) return <Spinner />;
  const evidenceBytes = s.evidence.reduce((n, e) => n + Number(e.bytes), 0);
  const evidenceObjects = s.evidence.reduce((n, e) => n + e.objects, 0);
  return (
    <>
      <PageHeader title="System status" description="Live checks, refreshed every 30 seconds." />
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat label="Release" value={<span className="font-mono text-base">{s.release}</span>} icon={<Server className="size-4" />} sub={`${s.environment} · Node ${s.node} · up since ${relative(s.startedAt)}`} />
        <Stat label="Database size" value={bytes(Number(s.database.bytes))} icon={<Database className="size-4" />} sub={`PostgreSQL ${s.database.version.split(" ")[0]} · ${s.database.migrations.applied} migrations`} />
        <Stat label="Evidence stored" value={bytes(evidenceBytes)} icon={<HardDrive className="size-4" />} sub={`${num(evidenceObjects)} snapshots · driver ${s.storageDriver === "s3" ? "S3" : "database"}`} />
        <Stat label="Monitoring" value={s.metricsEndpoint ? "Metrics on" : "Metrics off"} icon={<Activity className="size-4" />}
          tone={s.metricsEndpoint ? "good" : "warning"} sub={s.errorReporting ? "Error reporting on" : "Error reporting off (no SENTRY_DSN)"} />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Dependencies" description="Checked by this API server when the page loads." />
          <ul className="divide-y divide-ink-700/60 text-sm">
            {Object.entries(CHECK_LABELS).map(([k, label]) => (
              <li key={k} className="flex items-center justify-between px-5 py-2.5"><span className="text-ink-200">{label}</span>{checkBadge(s.checks[k])}</li>
            ))}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Background jobs" description="When each worker queue last finished a job." />
          <Table stack>
            <thead><tr><Th>Queue</Th><Th>Runs every</Th><Th>Last success</Th><Th>Status</Th></tr></thead>
            <tbody>{s.queues.map((q) => (
              <tr key={q.name}>
                <Td><div className="text-ink-100">{q.label}</div><div className="font-mono text-xs text-ink-400">{q.name}</div></Td>
                <Td label="Runs every" className="tabular-nums">{q.everySec >= 60 ? `${q.everySec / 60} min` : `${q.everySec} s`}</Td>
                <Td label="Last success">{q.lastSuccessAt ? <span title={dateTime(q.lastSuccessAt)}>{relative(q.lastSuccessAt)}</span> : "—"}</Td>
                <Td label="Status"><Badge tone={q.status === "ok" ? "good" : q.status === "late" ? "critical" : "neutral"} dot>{QUEUE_TEXT[q.status]}</Badge></Td>
              </tr>
            ))}</tbody>
          </Table>
        </Card>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Largest tables" description={`Latest migration: ${s.database.migrations.latest ?? "none"}`} />
          <Table stack>
            <thead><tr><Th>Table</Th><Th className="text-right">Rows (approx.)</Th><Th className="text-right">Size incl. indexes</Th></tr></thead>
            <tbody>{s.database.largestTables.map((t) => (
              <tr key={t.name}><Td className="font-mono text-xs">{t.name}</Td><Td label="Rows (approx.)" className="text-right tabular-nums">{num(Number(t.approx_rows))}</Td><Td label="Size incl. indexes" className="text-right tabular-nums">{bytes(Number(t.bytes))}</Td></tr>
            ))}</tbody>
          </Table>
        </Card>
        <Card>
          <CardHeader title="Queues needing attention" />
          {s.emails.failed + s.emails.pending + s.storageDeletions.waiting === 0 ? <EmptyState title="Nothing waiting" /> : (
            <ul className="divide-y divide-ink-700/60 text-sm">
              <li className="flex justify-between px-5 py-2.5"><span>Emails waiting to send</span><span className="tabular-nums">{num(s.emails.pending)}</span></li>
              <li className={`flex justify-between px-5 py-2.5 ${s.emails.failed ? "text-warning" : ""}`}><span>Emails failed</span><span className="tabular-nums">{num(s.emails.failed)}</span></li>
              <li className="flex justify-between px-5 py-2.5"><span>Evidence files waiting to be deleted</span><span className="tabular-nums">{num(s.storageDeletions.waiting)}</span></li>
              <li className={`flex justify-between px-5 py-2.5 ${s.storageDeletions.failing ? "text-warning" : ""}`}><span>Deletions failing (3+ attempts)</span><span className="tabular-nums">{num(s.storageDeletions.failing)}</span></li>
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
