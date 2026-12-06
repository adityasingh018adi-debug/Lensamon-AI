"use client";
/** Shared support-ticket UI: labels, badges and the message thread. */
import { Lock } from "lucide-react";
import { dateTime } from "@/lib/format";
import { Badge, cx } from "@/components/ui";

export const CATEGORIES = [
  { value: "general", label: "General question" },
  { value: "camera", label: "Camera or connection" },
  { value: "ai", label: "AI alerts" },
  { value: "billing", label: "Billing" },
  { value: "account", label: "Account and users" },
  { value: "bug", label: "Something is broken" },
] as const;
export const PRIORITIES = [
  { value: "low", label: "Low" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent (monitoring is down)" },
] as const;
export const categoryLabel = (c: string) => CATEGORIES.find((x) => x.value === c)?.label ?? c;

export function TicketStatus({ status, staff = false }: { status: string; staff?: boolean }) {
  const map: Record<string, { label: string; tone: "accent" | "warning" | "good" | "neutral" }> = {
    open: { label: staff ? "Open" : "Waiting for Lensmon AI", tone: "accent" },
    pending: { label: staff ? "Waiting on client" : "Waiting for your reply", tone: "warning" },
    resolved: { label: "Resolved", tone: "good" },
    closed: { label: "Closed", tone: "neutral" },
  };
  const s = map[status] ?? { label: status, tone: "neutral" as const };
  return <Badge tone={s.tone} dot>{s.label}</Badge>;
}

export function PriorityBadge({ priority }: { priority: string }) {
  if (priority === "urgent") return <Badge tone="critical">Urgent</Badge>;
  if (priority === "high") return <Badge tone="serious">High</Badge>;
  if (priority === "low") return <Badge tone="neutral">Low</Badge>;
  return <Badge tone="neutral">Normal</Badge>;
}

export type Message = { id: string; body: string; created_at: string; author_kind: "client" | "staff"; author_name: string; is_internal?: boolean };

export function Thread({ messages, staffView = false }: { messages: Message[]; staffView?: boolean }) {
  return (
    <ol className="space-y-4">
      {messages.map((m) => {
        const mine = staffView ? m.author_kind === "staff" : m.author_kind === "client";
        return (
          <li key={m.id} className={cx("rounded-xl border px-4 py-3",
            m.is_internal ? "border-warning/40 bg-warning/5" : m.author_kind === "staff" ? "border-accent-500/30 bg-accent-500/5" : "border-ink-700 bg-ink-850",
            mine ? "ml-0 md:ml-10" : "mr-0 md:mr-10")}>
            <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium text-ink-100">{m.author_name}</span>
              {m.author_kind === "staff" && !staffView && <Badge tone="accent">Lensmon AI</Badge>}
              {staffView && <span className="text-ink-400">{m.author_kind === "staff" ? "Staff" : "Client"}</span>}
              {m.is_internal && <span className="inline-flex items-center gap-1 text-warning"><Lock className="size-3" /> Internal note, not visible to the client</span>}
              <span className="ml-auto text-ink-400">{dateTime(m.created_at)}</span>
            </div>
            <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-200">{m.body}</div>
          </li>
        );
      })}
    </ol>
  );
}
