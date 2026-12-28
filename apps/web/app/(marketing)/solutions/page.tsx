import type { Metadata } from "next";
import Link from "next/link";
import { PageHero } from "@/components/marketing/blocks";
import { INDUSTRIES, PilotBadge, SOLUTIONS } from "@/components/marketing/solutions-data";

export const metadata: Metadata = {
  title: "Solutions",
  description: "AI camera monitoring on your existing CCTV: intrusion and after-hours alerts, camera health and uptime, multi-branch operations, and food safety checks in pilot.",
};

export default function Solutions() {
  return (
    <>
      <PageHero eyebrow="Solutions" title="Choose the outcome, keep your cameras">
        Each solution runs on the CCTV and NVRs you already have. Pick what matters for each site and camera, and change it any time.
      </PageHero>
      <nav aria-label="Solutions on this page" className="border-b border-white/5">
        <ul className="mx-auto flex max-w-7xl flex-wrap gap-2 px-4 py-4 sm:px-6 lg:px-8">
          {SOLUTIONS.map((s) => (
            <li key={s.id}><a href={`#${s.id}`} className="block rounded-full border border-ink-700 px-3 py-1.5 text-sm text-ink-200 hover:border-ink-500 hover:text-white">{s.label}</a></li>
          ))}
        </ul>
      </nav>
      {SOLUTIONS.map((s, i) => (
        <section key={s.id} id={s.id} className={`scroll-mt-20 ${i % 2 ? "bg-ink-900/50" : ""}`}>
          <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-2xl font-semibold tracking-tight text-white">{s.label}</h2>
              {s.status === "pilot" && <PilotBadge />}
            </div>
            <p className="mt-3 max-w-2xl text-ink-200">{s.outcome}</p>
            <ul className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {s.cases.map(({ icon: Icon, title, body }) => (
                <li key={title} className="rounded-xl border border-ink-700 bg-ink-800/60 p-5">
                  <Icon className="size-5 text-accent-400" aria-hidden />
                  <h3 className="mt-3 font-semibold text-white">{title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-ink-300">{body}</p>
                </li>
              ))}
            </ul>
            {s.status === "pilot" && (
              <p className="mt-6 max-w-2xl text-sm text-ink-400">
                These checks are switched on only after they have been tested on real footage from sites like yours. Until then they
                stay off in the product. Ask us about joining the pilot.
              </p>
            )}
          </div>
        </section>
      ))}
      <section className="border-t border-white/5">
        <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
          <h2 className="text-2xl font-semibold tracking-tight text-white">Industries</h2>
          <ul className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {INDUSTRIES.map(({ icon: Icon, name, body }) => (
              <li key={name} className="rounded-xl border border-ink-700 bg-ink-800/60 p-5">
                <Icon className="size-5 text-accent-400" aria-hidden />
                <h3 className="mt-3 font-semibold text-white">{name}</h3>
                <p className="mt-1.5 text-sm text-ink-300">{body}</p>
              </li>
            ))}
          </ul>
          <Link href="/contact" className="mt-10 inline-block rounded-lg bg-accent-500 px-5 py-2.5 text-sm font-medium text-white hover:bg-accent-600">Request a demo</Link>
        </div>
      </section>
    </>
  );
}
