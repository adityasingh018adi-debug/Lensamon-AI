import { PageEmblem } from "@/components/three/PageEmblem";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
export { cx };

type BtnVariant = "primary" | "secondary" | "ghost" | "danger";
const btn: Record<BtnVariant, string> = {
  primary: "lm-key lm-key-blue bg-accent-600 text-white hover:bg-accent-700 disabled:bg-accent-700/60",
  secondary: "lm-key lm-key-steel border border-ink-600 bg-ink-800 text-ink-100 hover:bg-ink-750 hover:border-ink-400",
  ghost: "text-ink-200 hover:bg-ink-750 hover:text-white",
  danger: "lm-key lm-key-red bg-critical-strong text-white hover:brightness-110",
};
const btnBase = "inline-flex items-center justify-center gap-2 rounded-lg px-3.5 h-9 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60";

export function Button({ variant = "primary", className, ...p }: ComponentProps<"button"> & { variant?: BtnVariant }) {
  return <button className={cx(btnBase, btn[variant], className)} {...p} />;
}
export function ButtonLink({ variant = "primary", className, ...p }: ComponentProps<typeof Link> & { variant?: BtnVariant }) {
  return <Link className={cx(btnBase, btn[variant], className)} {...p} />;
}

export function Card({ className, ...p }: ComponentProps<"div">) {
  return <div className={cx("lm-card rounded-xl border border-ink-700", className)} {...p} />;
}
export function CardHeader({ title, description, action }: { title: ReactNode; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 border-b border-ink-700 px-4 py-3 sm:px-5">
      <div className="min-w-0 flex-1 basis-40">
        <h2 className="text-sm font-semibold text-white">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-ink-300">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="flex min-w-0 flex-1 basis-72 items-center gap-3 sm:gap-4">
        <PageEmblem />
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-white">{title}</h1>
          {description && <p className="mt-1 text-sm text-ink-300">{description}</p>}
        </div>
      </div>
      {/* On a phone the buttons are one row that slides, with the main one first. */}
      {actions && <div className="lm-actions flex items-center gap-2 sm:flex-wrap">{actions}</div>}
    </div>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-ink-200">{label}</span>
      {children}
      {hint && !error && <span className="mt-1 block text-xs text-ink-400">{hint}</span>}
      {error && <span className="mt-1 block text-xs text-critical">{error}</span>}
    </label>
  );
}
/** Fills its space unless the caller gives a width. */
const width = (c?: string) => !/(^|\s)w-/.test(c ?? "") && "w-full";
const inputCls = "lm-well rounded-lg border border-ink-600 bg-ink-900 px-3 h-9 text-sm text-ink-100 placeholder:text-ink-400 focus:border-accent-500 focus:outline-none focus:ring-2 focus:ring-accent-500/25";
export function Input({ className, ...p }: ComponentProps<"input">) {
  return <input className={cx(inputCls, width(className), className)} {...p} />;
}
export function Select({ className, ...p }: ComponentProps<"select">) {
  return <select className={cx(inputCls, width(className), "pr-8", className)} {...p} />;
}
export function Textarea({ className, ...p }: ComponentProps<"textarea">) {
  return <textarea className={cx(inputCls, width(className), "h-auto py-2", className)} {...p} />;
}

type Tone = "neutral" | "accent" | "good" | "warning" | "serious" | "critical";
const tones: Record<Tone, string> = {
  neutral: "bg-ink-700/70 text-ink-200 ring-ink-600",
  accent: "bg-accent-500/12 text-accent-300 ring-accent-500/30",
  good: "bg-good/12 text-good ring-good/30",
  warning: "bg-warning/12 text-warning ring-warning/30",
  serious: "bg-serious/12 text-serious ring-serious/30",
  critical: "bg-critical/12 text-[#f87171] ring-critical/30",
};
export function Badge({ tone = "neutral", children, dot }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset", tones[tone])}>
      {dot && <span className="size-1.5 rounded-full bg-current" aria-hidden />}
      {children}
    </span>
  );
}

const subTone: Record<string, Tone> = { active: "good", trialing: "accent", past_due: "warning", suspended: "critical", expired: "critical", cancelled: "neutral" };
const subLabel: Record<string, string> = { active: "Active", trialing: "Trial", past_due: "Past due", suspended: "Suspended", expired: "Expired", cancelled: "Cancelled" };
export function SubscriptionBadge({ status }: { status: string | null | undefined }) {
  if (!status) return <Badge>No plan</Badge>;
  return <Badge tone={subTone[status] ?? "neutral"} dot>{subLabel[status] ?? status}</Badge>;
}

/** KPI tile. `value` must come from real data; pass null to show an em dash. With `href` the whole tile opens that page. */
export function Stat({ label, value, sub, icon, tone, href }: { href?: string; label: string; value: ReactNode; sub?: ReactNode; icon?: ReactNode; tone?: "good" | "critical" | "warning" }) {
  return (
    <Card data-tilt className={cx("relative px-4 py-3.5", href && "lm-lift")}>
      <div className="flex min-h-5 items-center justify-between gap-2 text-xs font-medium text-ink-300">
        {href ? <Link href={href} className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-accent-400">{label}</Link> : <span>{label}</span>}
        <span className={cx(!!icon && "lm-tile -my-1.5 size-8", tone === "good" && "text-good", tone === "critical" && "text-critical", tone === "warning" && "text-warning")}>{icon}</span>
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-white">{value}</div>
      {sub && <div className="mt-1 text-xs text-ink-400">{sub}</div>}
    </Card>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-8 text-center">
      {icon && <div className="mb-3 text-ink-400">{icon}</div>}
      <p className="text-sm font-medium text-ink-100">{title}</p>
      {children && <p className="mt-1 max-w-md text-xs leading-relaxed text-ink-300">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Alert({ tone = "neutral", children }: { tone?: "neutral" | "critical" | "good" | "warning"; children: ReactNode }) {
  const t = { neutral: "border-ink-600 bg-ink-800 text-ink-200", critical: "border-critical/40 bg-critical/10 text-[#fca5a5]", good: "border-good/40 bg-good/10 text-[#86efac]", warning: "border-warning/40 bg-warning/10 text-[#fcd34d]" }[tone];
  return <div role={tone === "critical" ? "alert" : "status"} className={cx("rounded-lg border px-3.5 py-2.5 text-sm", t)}>{children}</div>;
}

/** `stack`: on a phone every row becomes a small card. Give the cells a `label`, because the headings are hidden there. */
export function Table({ children, stack }: { children: ReactNode; stack?: boolean }) {
  return <div className="overflow-x-auto"><table className={cx("w-full text-left text-sm", stack && "lm-stack")}>{children}</table></div>;
}
export const Th = ({ children, className }: { children?: ReactNode; className?: string }) =>
  <th className={cx("border-b border-ink-700 px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-ink-400", className)}>{children}</th>;
export const Td = ({ children, className, colSpan, label }: { children?: ReactNode; className?: string; colSpan?: number; label?: string }) =>
  <td data-label={label} colSpan={colSpan} className={cx("border-b border-ink-700/60 px-4 py-3 text-ink-200", className)}>{children}</td>;

export function Modal({ open, title, onClose, children, width = "max-w-lg" }: { open: boolean; title: string; onClose: () => void; children: ReactNode; width?: string }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink-950/80 p-4 pt-[8vh] backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className={cx("lm-pop lm-card w-full rounded-xl border border-ink-600", width)}>
        <div className="flex items-center justify-between border-b border-ink-700 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-white">{title}</h2>
          <button onClick={onClose} className="rounded-md px-2 text-lg leading-none text-ink-300 hover:text-white" aria-label="Close">×</button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

/** Grey blocks in the shape of the page while its data loads. */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cx("lm-skeleton", className)} aria-hidden />;
}

export function Spinner() {
  return <div className="flex justify-center py-16"><div className="size-6 animate-spin rounded-full border-2 border-ink-600 border-t-accent-400" aria-label="Loading" /></div>;
}
