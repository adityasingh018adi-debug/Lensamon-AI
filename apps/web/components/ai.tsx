"use client";
/** Shared AI / alerts UI: labels, badges, the zone drawing surface and the notification bell. */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Bell, CheckCheck } from "lucide-react";
import { api } from "@/lib/api";
import { relative } from "@/lib/format";
import { Badge, cx } from "@/components/ui";

export type Priority = "critical" | "high" | "medium" | "low";
export type Point = [number, number];

export const TYPE_LABEL: Record<string, string> = {
  person: "Person detected", vehicle: "Vehicle detected", intrusion: "Intrusion", loitering: "Loitering",
  tamper: "Camera tampering", obstruction: "Camera view blocked", area_check: "Area not clear or clean", people_count: "Staff missing or crowd", ppe: "PPE missing", hand_hygiene: "Hand hygiene",
};
export const TYPE_HELP: Record<string, string> = {
  person: "Alerts when a person is seen (optionally only inside a zone).",
  vehicle: "Alerts when a car, motorcycle, bus or truck is seen.",
  intrusion: "Alerts when a person enters a restricted zone you draw.",
  loitering: "Alerts when the same person stays in view (or in a zone) longer than the time you set.",
  tamper: "Alerts when the camera is covered, turned away, or loses focus.",
  obstruction: "Alerts when part of the view is blocked by an object.",
  area_check: "Alerts when a marked area looks different from the photo you approved, for example items left on a machine or a table not cleaned. It sees that something changed, not what it is.",
  people_count: "Counts people in an area. Alerts when there are too few (a desk or station without staff) or too many (a queue) for the time you set. People hidden behind others or equipment can be missed.",
  ppe: "Alerts when someone in the area is missing a required item, such as a cap or mask. Only items your own AI test has passed can be used (Food safety, Teach AI).",
  hand_hygiene: "Recognises handwashing at a sink and checks people washed within the time you set. Not available yet.",
};

const PRIORITY: Record<Priority, { label: string; tone: "critical" | "serious" | "warning" | "neutral" }> = {
  critical: { label: "Critical", tone: "critical" }, high: { label: "High", tone: "serious" },
  medium: { label: "Medium", tone: "warning" }, low: { label: "Low", tone: "neutral" },
};
export const PRIORITIES = Object.keys(PRIORITY) as Priority[];
export const priorityLabel = (p: string) => PRIORITY[p as Priority]?.label ?? p;
export function PriorityBadge({ priority }: { priority: string }) {
  const p = PRIORITY[priority as Priority] ?? { label: priority, tone: "neutral" as const };
  return <Badge tone={p.tone} dot>{p.label}</Badge>;
}

const ALERT_STATUS: Record<string, { label: string; tone: "accent" | "warning" | "good" | "neutral" }> = {
  open: { label: "New", tone: "accent" }, notified: { label: "New", tone: "accent" },
  acknowledged: { label: "Acknowledged", tone: "warning" }, under_review: { label: "Under review", tone: "warning" }, resolved: { label: "Resolved", tone: "good" }, dismissed: { label: "Dismissed", tone: "neutral" },
};
export function AlertStatusBadge({ status }: { status: string }) {
  const s = ALERT_STATUS[status] ?? { label: status, tone: "neutral" as const };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}
/** Same reference as in the export; search finds it. */
export const alertRef = (id: string) => `AL-${id.slice(0, 8).toUpperCase()}`;
export function VerificationBadge({ verification }: { verification: string }) {
  if (verification === "confirmed") return <Badge tone="good">Confirmed</Badge>;
  if (verification === "false_positive") return <Badge tone="neutral">False alarm</Badge>;
  return null;
}

const AI_STATUS: Record<string, { label: string; tone: "good" | "warning" | "serious" | "neutral" }> = {
  active: { label: "Analysing", tone: "good" }, pending: { label: "Starting", tone: "warning" },
  error: { label: "Problem", tone: "serious" }, disabled: { label: "Off", tone: "neutral" },
};
export function AiStatusBadge({ enabled, status, message }: { enabled: boolean; status: string; message?: string | null }) {
  const s = enabled ? AI_STATUS[status] ?? { label: status, tone: "neutral" as const } : AI_STATUS.disabled!;
  return <span title={message ?? undefined}><Badge tone={s.tone} dot>{s.label}</Badge></span>;
}

const pts = (p: Point[]) => p.map(([x, y]) => `${x},${y}`).join(" ");
export type ZoneShape = { id?: string; name: string; kind: "include" | "exclude"; polygon: Point[] };

/**
 * Overlay for drawing and showing zones. Coordinates are normalised (0..1) to the camera picture,
 * so the overlay must sit on a box with the camera's aspect ratio (the video is letter-boxed otherwise).
 */
export function ZoneOverlay({ zones, highlight, draft, onAddPoint, className }: {
  zones: ZoneShape[]; highlight?: string | null; draft?: Point[] | null; onAddPoint?: (p: Point) => void; className?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const click = (e: React.MouseEvent) => {
    if (!onAddPoint || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    onAddPoint([Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
  };
  return (
    <svg ref={ref} viewBox="0 0 1 1" preserveAspectRatio="none" onClick={click}
      className={cx("absolute inset-0 size-full", onAddPoint ? "cursor-crosshair" : "pointer-events-none", className)}
      role={onAddPoint ? "application" : "img"} aria-label={onAddPoint ? "Click on the picture to add zone corners" : "Detection zones"}>
      {zones.map((z) => {
        const ex = z.kind === "exclude";
        const on = highlight && z.id === highlight;
        const col = ex ? "#94a3b8" : "#3b9eff";
        return (
          <g key={z.id ?? z.name}>
            <polygon points={pts(z.polygon)} fill={col} fillOpacity={on ? 0.28 : 0.14} stroke={col} strokeWidth={on ? 3 : 2}
              strokeDasharray={ex ? "6 4" : undefined} vectorEffect="non-scaling-stroke" />
            <text x={z.polygon[0]![0]} y={z.polygon[0]![1]} dx="0" dy="-0.01" fontSize="0.03" fill="#fff" stroke="#000" strokeWidth="0.004" paintOrder="stroke"
              style={{ fontFamily: "inherit" }}>{z.name}{ex ? " (ignored)" : ""}</text>
          </g>
        );
      })}
      {draft && draft.length > 0 && (
        <g>
          {draft.length >= 3 ? <polygon points={pts(draft)} fill="#f59e0b" fillOpacity={0.2} stroke="#f59e0b" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            : <polyline points={pts(draft)} fill="none" stroke="#f59e0b" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
          {draft.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="0.009" fill={i === 0 ? "#fff" : "#f59e0b"} stroke="#000" strokeWidth="0.002" />)}
        </g>
      )}
    </svg>
  );
}

/** Box with the camera's aspect ratio, used under ZoneOverlay. */
export function CameraFrame({ resolution, children, className }: { resolution?: string | null; children: ReactNode; className?: string }) {
  const m = /^(\d+)x(\d+)$/.exec(resolution ?? "");
  const ratio = m ? `${m[1]} / ${m[2]}` : "16 / 9";
  return <div className={cx("relative w-full overflow-hidden bg-black", className)} style={{ aspectRatio: ratio }}>{children}</div>;
}

type Notification = { id: string; alert_id: string | null; template?: string; subject: string; body: string; created_at: string; read_at: string | null; priority: string | null; alert_status: string | null; href: string };

/** Header bell: unread in-app alert notifications for the signed-in user. Polls every 30 s while the tab is visible. */
export function NotificationBell() {
  const [data, setData] = useState<{ notifications: Notification[]; unread: number } | null>(null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    try { setData(await api("/tenant/notifications?limit=15")); } catch { /* keep last state; the bell is not critical */ }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const unread = data?.unread ?? 0;
  return (
    <div className="relative" ref={box}>
      <button onClick={() => { setOpen(!open); if (!open) void load(); }} className="relative rounded-md p-2 text-ink-200 hover:bg-ink-800 hover:text-strong"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} aria-expanded={open}>
        <Bell className="size-5" />
        {unread > 0 && <span className="absolute right-1 top-1 min-w-4 rounded-full bg-critical-strong px-1 text-center text-[10px] font-semibold leading-4 text-white">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="fixed inset-x-3 top-16 z-40 sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-[22rem] overflow-hidden rounded-xl border border-ink-600 bg-ink-850 shadow-2xl shadow-black/50">
          <div className="flex items-center justify-between border-b border-ink-700 px-4 py-2.5">
            <span className="text-sm font-semibold text-strong">Notifications</span>
            {unread > 0 && <button className="flex items-center gap-1 text-xs text-accent-300 hover:text-strong"
              onClick={async () => { await api("/tenant/notifications/read", { method: "POST", body: {} }).catch(() => {}); void load(); }}><CheckCheck className="size-3.5" /> Mark all read</button>}
          </div>
          {!data ? <p className="px-4 py-6 text-center text-xs text-ink-400">Loading…</p>
            : data.notifications.length === 0 ? <p className="px-4 py-6 text-center text-xs text-ink-400">No notifications yet. AI alerts for your cameras appear here.</p> : (
              <ul className="max-h-96 divide-y divide-ink-700/60 overflow-y-auto">
                {data.notifications.map((n) => (
                  <li key={n.id}>
                    <Link href={n.href} onClick={() => setOpen(false)}
                      className={cx("block px-4 py-2.5 hover:bg-ink-800", !n.read_at && "bg-accent-500/5")}>
                      <div className="flex items-start gap-2">
                        {!n.read_at && <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent-400" aria-label="Unread" />}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm text-ink-100">{n.subject}</div>
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-400">
                            {n.priority && <span>{priorityLabel(n.priority)}</span>}<span>{relative(n.created_at)}</span>
                          </div>
                        </div>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          <div className="flex justify-between border-t border-ink-700 px-4 py-2.5 text-xs text-accent-300"><Link href="/app/alerts" onClick={() => setOpen(false)} className="hover:text-strong">All alerts</Link>
            <Link href="/app/settings#phone-alerts" onClick={() => setOpen(false)} className="hover:text-strong">Get alerts on your phone</Link></div>
        </div>
      )}
    </div>
  );
}
