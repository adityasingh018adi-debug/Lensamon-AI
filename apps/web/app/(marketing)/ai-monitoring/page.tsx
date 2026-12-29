import type { Metadata } from "next";
import { Car, Clock, EyeOff, Flame, Footprints, ShieldAlert, User } from "lucide-react";
import { FeatureGrid, PageHero } from "@/components/marketing/blocks";

export const metadata: Metadata = { title: "AI Monitoring" };

export default function AiMonitoring() {
  return (
    <>
      <PageHero eyebrow="AI Monitoring" title="AI that assists your team, not replaces it">
        Lensmon AI analyses sampled frames from your cameras and raises an alert when a rule you configured is met.
        Every alert shows what was detected and how confident the model was, so a person makes the final call.
      </PageHero>
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <h2 className="mb-8 text-xl font-semibold text-navy-900">Detection modules</h2>
        <FeatureGrid items={[
          { icon: User, title: "Person detection", body: "Detect people in view, during the hours you choose." },
          { icon: Car, title: "Vehicle detection", body: "Cars, trucks, two-wheelers and buses at gates, yards and parking areas." },
          { icon: ShieldAlert, title: "Restricted-area intrusion", body: "Draw a zone on the camera view and get alerted when someone enters it." },
          { icon: Footprints, title: "Loitering", body: "Alert when a person remains inside a zone longer than the time you set." },
          { icon: EyeOff, title: "Tampering & obstruction", body: "Detect a covered, blurred, moved or blacked-out camera." },
          { icon: Flame, title: "Smoke & fire (experimental)", body: "Offered only after evaluation on real footage. Not a replacement for certified fire detection systems." },
        ]} />
        <div className="mt-14 grid gap-6 lg:grid-cols-3">
          {[
            { icon: Clock, t: "No alert storms", b: "Cooldowns and event grouping turn one continuous event into one alert, updated as it continues." },
            { icon: ShieldAlert, t: "Confidence, not certainty", b: "AI can be wrong. We show confidence scores, let your team mark false positives, and never present a detection as proof of wrongdoing." },
            { icon: EyeOff, t: "No facial recognition", b: "Lensmon AI does not identify people or perform biometric matching." },
          ].map(({ icon: Icon, t, b }) => (
            <div key={t} className="rounded-xl border border-slate-200 bg-white p-6">
              <Icon className="size-5 text-brand-600" aria-hidden />
              <h3 className="mt-3 font-semibold text-navy-900">{t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{b}</p>
            </div>
          ))}
        </div>
        <p className="mt-10 text-xs leading-relaxed text-slate-500">
          Detection performance depends on camera position, lighting, resolution and scene. We publish measured results
          for our models as they are evaluated and do not quote accuracy figures we have not tested.
        </p>
      </section>
    </>
  );
}
