"use client";
import { useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { relative } from "@/lib/format";
import { Alert, Badge, Button, Card, CardHeader, Spinner } from "./ui";

type Session = { id: string; device: string; ip: string | null; created_at: string; last_seen_at: string; current: boolean };

/** Every device that is signed in to this person's own account. */
export function SessionsCard() {
  const { data, error, reload } = useApi<{ sessions: Session[] }>("/auth/sessions");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signOut = async (id?: string) => {
    setBusy(true); setProblem(null);
    try { await api("/auth/sessions/sign-out", { method: "POST", body: { id } }); await reload(); } catch (e) { setProblem(errorMessage(e)); } finally { setBusy(false); }
  };
  const others = data?.sessions.filter((s) => !s.current).length ?? 0;
  return (
    <Card>
      <CardHeader title="Where you are signed in" description="If you do not know a device, sign it out and change your password."
        action={others > 1 ? <Button variant="secondary" disabled={busy} onClick={() => void signOut()}>Sign out all others</Button> : null} />
      {(error || problem) && <div className="p-5 pb-0"><Alert tone="critical">{error ?? problem}</Alert></div>}
      {!data && !error && <Spinner />}
      <ul className="divide-y divide-ink-700/60">
        {data?.sessions.map((s) => {
          const Icon = /iPhone|Android/.test(s.device) ? Smartphone : Monitor;
          return (
            <li key={s.id} className="flex items-center gap-3 px-5 py-3">
              <span className="lm-tile size-9"><Icon className="size-4" aria-hidden /></span>
              <div className="min-w-0 flex-1"><div className="truncate text-sm text-ink-100">{s.device}</div><div className="text-xs text-ink-400">{s.ip ?? "Unknown address"} · {s.current ? "active now" : relative(s.last_seen_at)}</div></div>
              {s.current ? <Badge tone="good" dot>This device</Badge> : <Button variant="secondary" disabled={busy} onClick={() => void signOut(s.id)}>Sign out</Button>}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
