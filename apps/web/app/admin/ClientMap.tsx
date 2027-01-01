"use client";
import Link from "next/link";
import { useApi } from "@/lib/useApi";
import { daysUntil } from "@/lib/format";
import { Card, CardHeader, EmptyState, Skeleton } from "@/components/ui";
import { Key, World } from "@/components/three/World";
import type { Tower } from "@/components/three/skyline";

type Row = { id: string; name: string; status: string; subscription_status: string | null; current_period_end: string | null; camera_count: number; camera_limit: number | null };
const LOOK: Record<Tower["state"], { label: string; colour: string }> = {
  active: { label: "Active", colour: "var(--color-good)" }, trial: { label: "Trial", colour: "var(--color-accent-500)" },
  ending: { label: "Ends in 14 days", colour: "var(--color-warning)" }, ended: { label: "Ended or stopped", colour: "var(--color-critical)" },
};
const stateOf = (r: Row): Tower["state"] => {
  if (r.status !== "active" || !r.subscription_status || !["active", "trialing", "past_due"].includes(r.subscription_status)) return "ended";
  if (r.subscription_status === "past_due" || (r.current_period_end && daysUntil(r.current_period_end) <= 14)) return "ending";
  return r.subscription_status === "trialing" ? "trial" : "active";
};

/** Real clients as 3D towers: height is the plan's cameras, the white part is the cameras in use. */
export function ClientMap() {
  const MAX = 24, { data } = useApi<{ total: number; tenants: Row[] }>(`/platform/tenants?pageSize=${MAX}`);
  const items = (data?.tenants ?? []).filter((r) => r.status !== "deleted").map((r) => {
    const state = stateOf(r);
    return { id: r.id, name: r.name, href: `/admin/clients/${r.id}`, used: r.camera_count, limit: r.camera_limit ?? 0, state, about: `${r.camera_count} of ${r.camera_limit ?? 0} cameras · ${LOOK[state].label}` };
  });
  const used = (Object.keys(LOOK) as Tower["state"][]).filter((k) => items.some((i) => i.state === k));
  return (
    <Card className="mt-6">
      <CardHeader title="Clients" description="Each tower is a client. Glass: cameras in the plan. White: cameras in use. Select one to open it." action={<Link href="/admin/clients" className="whitespace-nowrap text-xs text-accent-300 hover:text-white">All clients</Link>} />
      <div className="p-4 sm:p-5">
        {!data ? <Skeleton className="aspect-[4/3] sm:aspect-[21/9]" /> : items.length === 0 ? <EmptyState title="No clients yet" /> : (
          <World items={items} load={async () => (await import("@/components/three/skyline")).startSkyline} className="aspect-[4/3] sm:aspect-[21/9]" label="Clients"
            hint={data.total > MAX ? `The ${MAX} newest of ${data.total} clients` : "Point at a tower to read it"} legend={used.map((k) => <Key key={k} colour={LOOK[k].colour}>{LOOK[k].label}</Key>)}
            fallback={<ul className="grid gap-x-6 text-sm sm:grid-cols-2">{items.map((i) => <li key={i.id} className="flex justify-between gap-3 border-b border-ink-700/60 py-2"><Link href={i.href} className="truncate text-ink-100 hover:text-accent-300">{i.name}</Link><span className="shrink-0 text-ink-300">{i.used} / {i.limit}</span></li>)}</ul>} />
        )}
      </div>
    </Card>
  );
}
