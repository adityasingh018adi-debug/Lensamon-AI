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
      <nav aria-label="Solutions on this page" className="border-b border-slate-200">
        <ul className="mx-auto flex max-w-7xl flex-wrap gap-2 px-4 py-4 sm:px-6 lg:px-8">
          {SOLUTIONS.map((s) => (
            <li key={s.id}><a href={`#${s.id}`} className="block rounded-full border border-slate-200 px-3 py-1.5 text-sm text-slate-700 hover:border-brand-600 hover:text-brand-600">{s.label}</a></li>
          ))}
        </ul>
      </nav>
      {SOLUTIONS.map((s, i) => (
        <section key={s.id} id={s.id} className={`scroll-mt-20 ${i % 2 ? "bg-white" : ""}`}>
          <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-2xl font-semibold tracking-tight text-navy-900">{s.label}</h2>
              {s.status === "pilot" && <PilotBadge />}
            </div>
            <p className="mt-3 max-w-2xl text-slate-700">{s.outcome}</p>
            <ul className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {s.cases.map(({ icon: Icon, title, body }) => (
                <li key={title} className="rounded-xl border border-slate-200 bg-white p-5">
                  <Icon className="size-5 text-brand-600" aria-hidden />
                  <h3 className="mt-3 font-semibold text-navy-900">{title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{body}</p>
                </li>
              ))}
            </ul>
            {s.status === "pilot" && (
              <p className="mt-6 max-w-2xl text-sm text-slate-500">
                These checks are switched on only after they have been tested on real footage from sites like yours. Until then they
                stay off in the product. Ask us about joining the pilot.
              </p>
            )}
          </div>
        </section>
      ))}
      <section className="border-t border-slate-200">
        <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
          <h2 className="text-2xl font-semibold tracking-tight text-navy-900">Industries</h2>
          <ul className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {INDUSTRIES.map(({ icon: Icon, name, body }) => (
              <li key={name} className="rounded-xl border border-slate-200 bg-white p-5">
                <Icon className="size-5 text-brand-600" aria-hidden />
                <h3 className="mt-3 font-semibold text-navy-900">{name}</h3>
                <p className="mt-1.5 text-sm text-slate-600">{body}</p>
              </li>
            ))}
          </ul>
          <Link href="/contact" className="mt-10 inline-block rounded-lg bg-brand-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-brand-700">Request a demo</Link>
        </div>
      </section>
    </>
  );
}
