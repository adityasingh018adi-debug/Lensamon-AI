import type { Metadata } from "next";
import Link from "next/link";
import { Bell, ClipboardCheck, ScanEye, Store } from "lucide-react";
import { Faq } from "@/components/marketing/blocks";
import { HowItWorks } from "@/components/marketing/HowItWorks";
import { KitchenHero } from "@/components/marketing/KitchenHero";
import { FeatureShowcase } from "@/components/marketing/FeatureShowcase";
import { OutletExplorer } from "@/components/marketing/OutletExplorer";
import { CentralKitchen, HospitalityDashboard, IndustryCards, ReportsSection, SectionHead, TrustSection, container } from "@/components/marketing/sections";
import { DemoRequestForm } from "@/components/marketing/DemoRequestForm";
import { PricingTable } from "@/components/marketing/PricingTable";
import { getPublicPlans } from "@/lib/public-plans";

export const metadata: Metadata = {
  title: { absolute: "Lensmon AI | AI CCTV monitoring for restaurants, hotels and central kitchens" },
  description: "Use your existing CCTV to monitor kitchens and outlets: restricted-area and after-hours alerts, camera health, hygiene photo checks and reports for cafés, restaurants, hotels and central kitchens.",
};
export const dynamic = "force-dynamic";

const BRANDS = ["Hikvision", "Dahua", "CP Plus", "Uniview", "Axis", "TP-Link VIGI", "Hanwha Wisenet", "ONVIF cameras"];

/** Verified customer reviews only. The section stays hidden while this list is empty. */
const TESTIMONIALS: { quote: string; name: string; role: string; company: string }[] = [];

export default async function Home() {
  const plans = await getPublicPlans();
  return (
    <>
      <KitchenHero />

      <section aria-label="What Lensmon gives you" className="border-b border-slate-200 bg-white">
        <ul className={`${container} grid grid-cols-2 gap-x-6 gap-y-7 py-9 lg:grid-cols-4`}>
          {[
            { icon: ScanEye, t: "AI-powered monitoring", b: "On the cameras you own" },
            { icon: Bell, t: "Real-time alerts", b: "In the app and by email" },
            { icon: Store, t: "Multi-outlet monitoring", b: "Every location, one account" },
            { icon: ClipboardCheck, t: "Food safety visibility", b: "Photos, checklists, temperatures" },
          ].map(({ icon: Icon, t, b }) => (
            <li key={t} className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <span className="lm-tile size-12"><Icon className="size-6" aria-hidden /></span>
              <span><span className="block font-semibold text-navy-900">{t}</span><span className="block text-sm text-slate-600">{b}</span></span>
            </li>
          ))}
        </ul>
      </section>

      <section id="industries" className={`${container} scroll-mt-16 py-20 lg:py-28`}>
        <SectionHead title="Built for the way kitchens and outlets really work">From a single café to a central kitchen that supplies every outlet.</SectionHead>
        <div className="mt-12"><IndustryCards /></div>
      </section>

      <section id="features" className="scroll-mt-16 bg-brand-50">
        <div className={`${container} py-20 lg:py-28`}>
          <SectionHead title="What Lensmon watches for">Each one shows what works today and what is still being developed, so you know exactly what you are buying.</SectionHead>
          <div className="mt-12"><FeatureShowcase /></div>
        </div>
      </section>

      <section id="how-it-works" className="scroll-mt-16 bg-navy-900 text-white" style={{ colorScheme: "dark" }}>
        <div className={`${container} py-20 lg:py-28`}>
          <SectionHead dark title="From your camera to your phone">Six steps, day and night. If video stops on the way, Lensmon tells you within minutes.</SectionHead>
          <div className="mt-10"><HowItWorks /></div>
        </div>
      </section>

      <section id="dashboard" className="scroll-mt-16 bg-navy-900 text-white" style={{ colorScheme: "dark" }}>
        <div className={`${container} py-20 lg:py-28`}>
          <SectionHead dark title="Your whole operation on one screen">Cameras, alerts, hygiene checks and every outlet, together.</SectionHead>
          <div className="mt-12" style={{ colorScheme: "light" }}><HospitalityDashboard /></div>
        </div>
      </section>

      <section id="outlets" className={`${container} grid scroll-mt-16 items-center gap-12 py-20 lg:grid-cols-5 lg:py-28`}>
        <div className="lg:col-span-2">
          <SectionHead title="Every location from one account">Each site keeps its own cameras, incidents, hygiene checks and people. Head office sees them all.</SectionHead>
          <ul className="lm-reveal mt-6 space-y-3 text-slate-700">
            <li>One subscription, counted by camera, shared across your locations.</li>
            <li>Reports for one outlet or for the whole company.</li>
            <li>Managers see only the cameras you give them.</li>
          </ul>
        </div>
        <div className="lm-reveal min-w-0 lg:col-span-3"><OutletExplorer /></div>
      </section>

      <section id="central-kitchen" className="scroll-mt-16 border-t border-slate-200">
        <div className={`${container} py-20 lg:py-28`}>
          <SectionHead title="Central kitchens, area by area">Follow food from receiving to dispatch, and see which area needs attention.</SectionHead>
          <div className="mt-12"><CentralKitchen /></div>
        </div>
      </section>

      <section id="reports" className="scroll-mt-16 bg-brand-50">
        <div className={`${container} py-20 lg:py-28`}>
          <SectionHead title="Reports ready for managers and audits">Download as PDF or Excel, for a day, an outlet or the whole business.</SectionHead>
          <div className="mt-12"><ReportsSection /></div>
        </div>
      </section>

      <section id="pricing" className={`${container} scroll-mt-16 py-20 lg:py-28`}>
        <SectionHead title="Pay for cameras, never for staff">Choose by the number of cameras you connect. GST extra.</SectionHead>
        <div className="mt-10">
          {plans?.length ? <PricingTable plans={plans} /> : <p className="text-slate-600">Prices are not loading right now. <Link href="/contact" className="font-semibold text-brand-600">Ask us for a quote</Link>.</p>}
        </div>
      </section>

      {TESTIMONIALS.length > 0 && (
        <section className="bg-brand-50">
          <div className={`${container} py-20`}>
            <SectionHead title="What our customers say" />
            <ul className="mt-12 grid gap-6 md:grid-cols-3">
              {TESTIMONIALS.map((t) => (
                <li key={t.name} className="lm-slab rounded-2xl border border-brand-100 bg-white p-7">
                  <p className="text-slate-700">&ldquo;{t.quote}&rdquo;</p>
                  <p className="mt-5 text-sm font-semibold text-navy-900">{t.name}</p>
                  <p className="text-xs text-slate-600">{t.role}, {t.company}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <section id="trust" className="scroll-mt-16 border-t border-slate-200">
        <div className={`${container} py-20 lg:py-28`}><TrustSection /></div>
      </section>

      <section className="bg-brand-50">
        <div className={`${container} grid gap-12 py-20 lg:grid-cols-5 lg:py-28`}>
          <div className="lg:col-span-2">
            <SectionHead title="Common questions" />
            <h3 className="mt-10 font-semibold text-navy-900">Works with your cameras and recorders</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">{BRANDS.join(", ")}. <Link href="/camera-compatibility" className="font-semibold text-brand-600">Check compatibility</Link></p>
          </div>
          <div className="lg:col-span-3">
            <Faq items={[
              { q: "Do I need new cameras?", a: "Usually not. Lensmon works with the IP cameras and NVRs you already have. At each site, a small app runs on any always-on Windows or Linux PC on the same network." },
              { q: "Can it detect hairnets, masks, gloves and hand-washing automatically?", a: "Not yet. Automatic detection is in development and will be released only after it is tested on real kitchens. Today, Lensmon takes scheduled photos from your cameras and your team marks any problem in a few taps." },
              { q: "Does Lensmon record my footage?", a: "Your recordings stay on your NVR. Lensmon keeps alert snapshots and hygiene photos only for the period you choose." },
              { q: "Do you use facial recognition?", a: "No. Lensmon detects people, vehicles and events. It does not identify anyone." },
              { q: "Do I have to open ports on my router?", a: "No. The site app only makes outgoing connections, so your recorder is not exposed to the internet." },
              { q: "How accurate is the AI?", a: "It depends on camera position, lighting and resolution, so we do not quote one figure. Every alert shows its confidence, and your team can mark false alarms." },
            ]} />
          </div>
        </div>
      </section>

      <section id="demo" className="scroll-mt-16 bg-navy-900 text-white" style={{ colorScheme: "dark" }}>
        <div className={`${container} grid gap-12 py-20 lg:grid-cols-2 lg:py-28`}>
          <div>
            <h2 className="text-3xl font-bold leading-tight tracking-tight sm:text-5xl">Every Kitchen. Every Outlet. Every Standard. <span className="text-[#a9b8ff]">Monitored Intelligently.</span></h2>
            <p className="mt-6 max-w-md text-lg leading-relaxed text-slate-300">Tell us about your kitchens and outlets. We&apos;ll set up a guided demo on your own CCTV and reply within one business day.</p>
          </div>
          <div className="lm-slab-dark rounded-2xl border border-white/10 p-6 sm:p-8">
            <h3 className="mb-5 text-lg font-semibold">Request a demo</h3>
            <DemoRequestForm />
          </div>
        </div>
      </section>
    </>
  );
}
