const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
export const rupees = (paise: number | null | undefined) => (paise === null || paise === undefined ? "—" : inr.format(paise / 100));
export const num = (n: number | null | undefined) => (n === null || n === undefined ? "—" : new Intl.NumberFormat("en-IN").format(n));
export const date = (d: string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
export const dateTime = (d: string | null | undefined) =>
  d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
export function relative(d: string | null | undefined) {
  if (!d) return "never";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
export const daysUntil = (d: string) => Math.ceil((new Date(d).getTime() - Date.now()) / 86_400_000);
export function bytes(n: number) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}
const WORDS: Record<string, string> = { Ai: "AI", Sla: "SLA", Whatsapp: "WhatsApp", Ppe: "PPE", Nvr: "NVR", Sms: "SMS", Api: "API", Pdf: "PDF", Csv: "CSV" };
export const humanize = (s: string) =>
  s.replace(/[._]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\b[A-Z][a-z]+\b/g, (w) => WORDS[w] ?? w);
const inr2 = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Exact amount in rupees and paise, for invoices, quotes and payments. */
export const money = (paise: number | null | undefined) => (paise === null || paise === undefined ? "—" : inr2.format(paise / 100));

/** An Edge device counts as online when it reported in the last three minutes. Its stored status is only "active", never "online". */
export const edgeOnline = (d: { status: string; last_seen_at: string | null }) => d.status === "active" && !!d.last_seen_at && Date.now() - new Date(d.last_seen_at).getTime() < 3 * 60_000;

/** "platform.tenant_created" → "Client created" */
export const actionWords = (a: string) => { const t = (a.split(".").slice(1).join(" ") || a).replace(/_/g, " ").replace(/\btenant\b/g, "client").replace(/\b2fa\b/g, "two-factor"); return t[0]!.toUpperCase() + t.slice(1); };
