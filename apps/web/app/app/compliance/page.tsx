"use client";
import { useState } from "react";
import { ClipboardCheck } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { date, num } from "@/lib/format";
import { Alert, ButtonLink, Card, CardHeader, EmptyState, PageHeader, Select, Skeleton } from "@/components/ui";
import { HBarList, PercentLine } from "@/components/charts";
import { Bar, Change, KIND, ScoreRing, type Compliance } from "@/components/compliance";

const shortDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });

export default function CompliancePage() {
  const [days, setDays] = useState(7);
  const [branch, setBranch] = useState("");
  const { data: d, error } = useApi<Compliance>(`/tenant/hygiene/compliance?days=${days}${branch ? `&branchId=${branch}` : ""}`);
  const branches = useApi<{ branches: { id: string; name: string }[] }>("/tenant/hygiene/day");
  return (
    <>
      <PageHeader title="Hygiene compliance" description="How many of your planned checks were done and passed."
        actions={<>
          {(branches.data?.branches.length ?? 0) > 1 && <Select aria-label="Location" className="!w-auto" value={branch} onChange={(e) => setBranch(e.target.value)}><option value="">All locations</option>{branches.data!.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}
          <Select aria-label="Period" className="!w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 14, 30].map((n) => <option key={n} value={n}>Last {n} days</option>)}</Select>
          <ButtonLink variant="secondary" href="/app/hygiene">Today&apos;s checks</ButtonLink></>} />
      {error && <div className="mb-4"><Alert tone="critical">{error}</Alert></div>}
      {!d ? !error && <div className="grid grid-cols-1 gap-4 lg:grid-cols-2"><Skeleton className="h-60" /><Skeleton className="h-60" /></div> : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Score" description={d.score === null ? undefined : <Change now={d.score} before={d.previousScore} days={d.days} />} />
            {d.score === null ? <EmptyState icon={<ClipboardCheck className="size-6" />} title="Nothing to score in this period" action={<ButtonLink variant="secondary" href="/app/hygiene/setup">Set up checks</ButtonLink>}>Add tasks, temperature points or photo times, and let your team fill them in.</EmptyState> : (
              <div className="flex flex-col items-center gap-6 p-5 sm:flex-row"><ScoreRing score={d.score} />
                <dl className="grid w-full flex-1 grid-cols-3 gap-3 text-center sm:text-left">
                  {[["Total checks", d.passed + d.failed], ["Passed", d.passed], ["Failed or missed", d.failed]].map(([l, v]) => <div key={l}><dt className="text-xs text-ink-300">{l}</dt><dd className="mt-1 text-xl font-semibold tabular-nums text-white">{num(v as number)}</dd></div>)}
                </dl></div>)}
          </Card>
          <Card>
            <CardHeader title="By type of check" />
            <div className="space-y-5 p-5">{d.kinds.map((x) => <div key={x.kind}><div className="mb-1.5 flex justify-between text-sm"><span className="text-ink-100">{KIND[x.kind]}</span><span className="tabular-nums text-ink-300">{x.score === null ? "No checks" : `${x.passed} of ${x.passed + x.failed} · ${x.score}%`}</span></div><Bar score={x.score} /></div>)}</div>
          </Card>
          <Card>
            <CardHeader title="Score by day" description="A gap is a day without checks" />
            <div className="p-5"><PercentLine label="Compliance score by day" noData="no checks" data={d.trend.map((t) => ({ label: shortDay(t.day), value: t.score, hint: `${date(t.day)} · ${t.passed} of ${t.passed + t.failed} passed` }))} empty="No checks in this period." /></div>
          </Card>
          <Card>
            <CardHeader title="By location" description="Lowest score first" />
            {d.branches.length === 0 ? <EmptyState title="No checks in this period" /> : <ul className="divide-y divide-ink-700/60">{d.branches.map((b) => (
              <li key={b.name} className="px-5 py-3"><div className="mb-1.5 flex justify-between gap-3 text-sm"><span className="truncate text-ink-100">{b.name}</span><span className="shrink-0 tabular-nums text-ink-300">{b.passed} of {b.passed + b.failed} · {b.score}%</span></div><Bar score={b.score} /></li>))}</ul>}
          </Card>
          <Card>
            <CardHeader title="Failed most often" description="Marked as a problem, outside the limit, or missed" />
            <div className="p-5"><HBarList unit="times" data={d.topFailures.map((x) => ({ label: x.name, value: x.count }))} empty="Nothing failed in this period." /></div>
          </Card>
          <Card>
            <CardHeader title="How the score is calculated" />
            <div className="grid gap-4 p-5 text-sm leading-relaxed text-ink-200">
              <p><strong className="text-white">Score = passed ÷ (passed + failed).</strong> Every check counts the same.</p>
              <p><strong className="text-white">Passed:</strong> a task done, also when late; a temperature inside its limit; a photo your team reviewed as OK. <strong className="text-white">Failed:</strong> a problem, a reading outside the limit, or anything missed by more than 30 minutes.</p>
              <p><strong className="text-white">Not counted:</strong> checks not due yet, photos nobody reviewed, and AI alerts. People record these results. The score helps you improve; it is not an official food-safety certificate.</p>
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
