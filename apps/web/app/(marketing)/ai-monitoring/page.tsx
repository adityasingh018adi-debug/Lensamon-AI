import type { Metadata } from "next";
import { PageHero } from "@/components/marketing/blocks";
import { AlertExample, FeatureVisual, StatusBadge } from "@/components/marketing/detection";
import { FEATURES } from "@/components/marketing/hospitality-data";

export const metadata: Metadata = {
  title: "AI monitoring for kitchens and outlets",
  description: "Restricted-area, after-hours, dispatch bay and camera offline alerts on your existing CCTV, with hygiene photo checks today and automatic PPE detection in development.",
};

export default function AiMonitoring() {
  return (
    <>
      <PageHero eyebrow="AI monitoring" title="AI that helps your team, and tells you what it can do">
        Lensmon raises an alert when a rule you set is met. A person always makes the final call.
      </PageHero>
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <h2 className="sr-only">Monitoring features</h2>
        <ul className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => {
            const Icon = f.icon;
            return (
              <li key={f.id} id={f.id} className="lm-reveal flex scroll-mt-24 flex-col overflow-hidden lm-slab rounded-2xl border border-slate-200 bg-white">
                <FeatureVisual feature={f} small sizes="(min-width: 1024px) 400px, (min-width: 768px) 50vw, 100vw" />
                <div className="flex flex-1 flex-col p-5">
                  <h3 className="flex items-center gap-2.5 text-lg font-semibold text-navy-900"><Icon className="size-5 text-brand-600" aria-hidden />{f.title}</h3>
                  <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600">{f.body}</p>
                  <div className="my-4"><StatusBadge status={f.status} /></div>
                  <AlertExample feature={f} />
                </div>
              </li>
            );
          })}
        </ul>
        <p className="mt-4 text-xs text-slate-600">Pictures and alerts are illustrations, not customer sites or live detections.</p>
        <dl className="mt-16 grid gap-8 md:grid-cols-3">
          {[
            ["No alert storms", "One continuous event becomes one alert, updated as it continues."],
            ["Confidence, not certainty", "AI can be wrong. Every alert shows its confidence, and your team can mark false alarms."],
            ["No facial recognition", "Lensmon does not identify people or match faces."],
          ].map(([t, b]) => <div key={t} className="border-t border-slate-200 pt-5"><dt className="font-semibold text-navy-900">{t}</dt><dd className="mt-1.5 text-sm leading-relaxed text-slate-600">{b}</dd></div>)}
        </dl>
        <p className="mt-10 max-w-3xl text-sm leading-relaxed text-slate-600">
          Results depend on camera position, lighting and resolution. We do not quote accuracy figures we have not tested.
          Lensmon is not a replacement for certified fire, intrusion or food safety systems.
        </p>
      </section>
    </>
  );
}
