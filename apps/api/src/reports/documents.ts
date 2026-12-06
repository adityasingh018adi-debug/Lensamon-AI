/** Turns report query results into export documents (see export.ts). */
import type { Col, ReportDoc, Section } from "./export.js";
import { istDateTime } from "./export.js";

const n = (v: unknown) => new Intl.NumberFormat("en-IN").format(Number(v ?? 0));
const pct = (v: unknown) => (v === null || v === undefined ? "No health data" : `${Number(v).toFixed(2)}%`);
const rupees = (paise: unknown) => `₹${(Number(paise ?? 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function periodLabel(from: string, to: string) {
  const f = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return `${f(from)} – ${f(to)} (India time)`;
}

const DAILY: Col[] = [
  { key: "day", label: "Date", kind: "date", width: 12 },
  { key: "alerts", label: "Alerts", kind: "int" },
  { key: "critical", label: "Critical", kind: "int" },
  { key: "high", label: "High", kind: "int" },
  { key: "medium", label: "Medium", kind: "int" },
  { key: "low", label: "Low", kind: "int" },
  { key: "ai_events", label: "AI events", kind: "int" },
  { key: "outages", label: "Outages", kind: "int" },
  { key: "uptime_pct", label: "Uptime %", kind: "pct" },
];
const CAMERAS: Col[] = [
  { key: "name", label: "Camera", width: 22 },
  { key: "branch", label: "Branch", width: 18 },
  { key: "state", label: "Status now", width: 12 },
  { key: "uptime_pct", label: "Uptime %", kind: "pct" },
  { key: "outages", label: "Outages", kind: "int" },
  { key: "checks", label: "Health checks", kind: "int" },
  { key: "ai_events", label: "AI events", kind: "int" },
  { key: "alerts", label: "Alerts", kind: "int" },
  { key: "critical", label: "Critical", kind: "int" },
  { key: "last_connected_at", label: "Last connected", kind: "datetime" },
];
const ALERTS: Col[] = [
  { key: "first_seen_at", label: "First seen", kind: "datetime" },
  { key: "camera", label: "Camera", width: 16 },
  { key: "branch", label: "Branch", width: 14 },
  { key: "detection_type", label: "Type", width: 12 },
  { key: "priority", label: "Priority", width: 9 },
  { key: "status", label: "Status", width: 11 },
  { key: "verification", label: "Verification", width: 11 },
  { key: "title", label: "Title", width: 24 },
  { key: "event_count", label: "Events", kind: "int", width: 7 },
  { key: "acknowledged_at", label: "Acknowledged", kind: "datetime" },
  { key: "acknowledged_by", label: "Acknowledged by", width: 14 },
  { key: "resolved_at", label: "Resolved", kind: "datetime" },
  { key: "resolution_note", label: "Note", width: 20 },
];

const camState = (r: { status: string; deleted: boolean }) => (r.deleted ? "removed" : r.status.replace(/_/g, " "));

type Summary = Awaited<ReturnType<typeof import("./queries.js").tenantSummary>>;

export function summaryMeta(s: Summary, scope: string, generatedAt: Date): [string, string][] {
  const t = s.totals as Record<string, unknown>;
  const meta: [string, string][] = [
    ["Period", periodLabel(s.range.from, s.range.to)],
    ["Scope", scope],
    ["Cameras in scope", n(t.cameras)],
    ["Alerts", `${n(t.alerts)} (critical ${n(t.critical)}, high ${n(t.high)}, medium ${n(t.medium)}, low ${n(t.low)})`],
    ["Acknowledged / resolved", `${n(t.acknowledged)} / ${n(t.resolved)}`],
    ["Verified real / false alarms", `${n(t.confirmed)} / ${n(t.false_positive)}`],
    ["Median time to acknowledge", t.median_ack_minutes === null ? "No acknowledged alerts" : `${t.median_ack_minutes} min`],
    ["Camera uptime (share of health checks online)", pct(t.uptime_pct)],
    ["Outages (camera went offline or failing)", n(t.outages)],
    ["AI events", n(t.ai_events)],
  ];
  if (s.usage) {
    meta.push(["AI frames analysed", n(s.usage.ai_frames)], ["Notifications sent", n(s.usage.notifications_sent)],
      ["Peak cameras connected in a day", n(s.usage.cameras_connected_peak)]);
  }
  meta.push(["Health and AI figures updated", s.rollupUpdatedAt ? istDateTime(s.rollupUpdatedAt) + " IST" : "Not yet calculated"],
    ["Generated", istDateTime(generatedAt) + " IST"]);
  return meta;
}

export function summaryDoc(tenant: string, s: Summary, scope: string, now: Date): ReportDoc {
  const sections: Section[] = [
    { title: "Daily", columns: DAILY, rows: s.daily },
    { title: "Alerts by type", columns: [{ key: "detection_type", label: "Type" }, { key: "alerts", label: "Alerts", kind: "int" }, { key: "critical", label: "Critical", kind: "int" }], rows: s.byType },
    { title: "Branches", columns: [{ key: "name", label: "Branch" }, { key: "cameras", label: "Cameras", kind: "int" }, { key: "alerts", label: "Alerts", kind: "int" }, { key: "critical", label: "Critical", kind: "int" }, { key: "outages", label: "Outages", kind: "int" }, { key: "uptime_pct", label: "Uptime %", kind: "pct" }], rows: s.byBranch },
    { title: "Cameras", columns: CAMERAS, rows: s.cameras.map((r) => ({ ...r, state: camState(r) })) },
  ];
  return { title: "Monitoring summary", subtitle: tenant, meta: summaryMeta(s, scope, now), sections };
}

export function camerasDoc(tenant: string, rows: { status: string; deleted: boolean }[], period: string, scope: string, now: Date): ReportDoc {
  return {
    title: "Camera uptime and activity", subtitle: tenant,
    meta: [["Period", period], ["Scope", scope], ["Generated", istDateTime(now) + " IST"]],
    sections: [{ title: "Cameras", columns: CAMERAS, rows: rows.map((r) => ({ ...r, state: camState(r) })),
      note: "Uptime is the share of health checks that found the camera online. Cameras with no checks in the period show no uptime." }],
  };
}

export function alertsDoc(tenant: string, log: { rows: Record<string, unknown>[]; truncated: boolean }, limit: number, period: string, scope: string, now: Date): ReportDoc {
  return {
    title: "Alert log", subtitle: tenant,
    meta: [["Period", period], ["Scope", scope], ["Alerts listed", n(log.rows.length)], ["Generated", istDateTime(now) + " IST"]],
    sections: [{ title: "Alerts", columns: ALERTS, rows: log.rows,
      note: log.truncated ? `Only the newest ${n(limit)} alerts are included. Choose a shorter period, or export CSV/XLSX for more rows.` : undefined }],
  };
}

// ------------------------------------------------------------------ platform
type PSummary = Awaited<ReturnType<typeof import("./queries.js").platformSummary>>;

const TENANTS: Col[] = [
  { key: "name", label: "Client", width: 20 },
  { key: "plan_name", label: "Plan", width: 12 },
  { key: "status", label: "Status", width: 10 },
  { key: "cameras", label: "Cameras", kind: "int" },
  { key: "camera_limit", label: "Limit", kind: "int" },
  { key: "cameras_connected_peak", label: "Peak connected", kind: "int" },
  { key: "ai_frames", label: "AI frames", kind: "int" },
  { key: "ai_events", label: "AI events", kind: "int" },
  { key: "alerts", label: "Alerts", kind: "int" },
  { key: "notifications_sent", label: "Notifications", kind: "int" },
  { key: "storage_bytes", label: "Evidence storage", kind: "bytes" },
  { key: "net_rupees", label: "Net revenue (₹)", kind: "money" },
  { key: "open_tickets", label: "Open tickets", kind: "int" },
];

export function platformDoc(s: PSummary, now: Date): ReportDoc {
  const r = s.revenue as Record<string, unknown>;
  const t = s.tenants as Record<string, unknown>;
  const sp = s.support as Record<string, unknown>;
  return {
    title: "Platform report", subtitle: "Lensmon AI",
    meta: [
      ["Period", periodLabel(s.range.from, s.range.to)],
      ["Payments received", `${n(r.payments)} payments, ${rupees(r.gross_paise)} gross`],
      ["Refunded", rupees(r.refunded_paise)],
      ["Net received", rupees(r.net_paise)],
      ["Failed payment attempts", n(r.failed)],
      ["Clients", `${n(t.total)} total, ${n(t.new_in_range)} new in period`],
      ["Subscriptions now", `${n(t.active)} active, ${n(t.trialing)} trial, ${n(t.past_due)} past due, ${n(t.inactive)} inactive`],
      ["Support tickets", `${n(sp.opened)} opened, ${n(sp.resolved)} resolved, ${n(sp.open_now)} open now`],
      ["Median first response", sp.median_first_response_hours === null ? "No responses in period" : `${sp.median_first_response_hours} h`],
      ["Generated", istDateTime(now) + " IST"],
    ],
    sections: [
      { title: "Clients", columns: TENANTS, rows: s.tenantRows.map((x) => ({ ...x, net_rupees: Number(x.net_paise) / 100 })),
        note: "Revenue counts payments captured in the period, minus amounts refunded on them so far. Amounts include GST." },
      { title: "Revenue by day", columns: [{ key: "day", label: "Date", kind: "date" }, { key: "payments", label: "Payments", kind: "int" }, { key: "net_rupees", label: "Net received (₹)", kind: "money" }],
        rows: s.revenueDaily.map((x) => ({ ...x, net_rupees: Number(x.net_paise) / 100 })) },
    ],
  };
}
