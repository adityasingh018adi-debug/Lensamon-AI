import type { Metadata } from "next";
import Link from "next/link";
import { PageHero } from "@/components/marketing/blocks";
import { CentralKitchen, IndustryCards, SectionHead, container } from "@/components/marketing/sections";
import { SolutionTabs } from "@/components/marketing/solutions";

export const metadata: Metadata = {
  title: "Solutions for cafés, restaurants, hotels and central kitchens",
  description: "AI camera monitoring on your existing CCTV for cafés, QSR chains, hotels, commercial central kitchens and food processing units.",
};

export default function Solutions() {
  return (
    <>
      <PageHero eyebrow="Solutions" title="One platform for every place you make and serve food">
        Start with one kitchen, then add outlets as you grow. Your cameras and recorders stay the same.
      </PageHero>
      <section className={`${container} py-16 lg:py-20`}>
        <h2 className="sr-only">Industries</h2>
        <IndustryCards linked={false} />
      </section>
      <section className="bg-brand-50">
        <div className={`${container} py-20`}>
          <SectionHead title="Choose the outcome you need">Turn on what matters at each site, and change it any time.</SectionHead>
          <div className="mt-10"><SolutionTabs /></div>
        </div>
      </section>
      <section id="areas" className={`${container} scroll-mt-16 py-20`}>
        <SectionHead title="Inside a central kitchen">What Lensmon can watch in each area.</SectionHead>
        <div className="mt-12"><CentralKitchen /></div>
      </section>
      <section className="bg-navy-900 text-strong" style={{ colorScheme: "dark" }}>
        <div className={`${container} flex flex-wrap items-center justify-between gap-6 py-14`}>
          <div><h2 className="text-2xl font-bold tracking-tight">See it on your own cameras</h2><p className="mt-2 text-slate-300">Lensmon also works for factories, warehouses and shops.</p></div>
          <Link href="/contact" className="lm-btn rounded-lg bg-brand-600 px-6 py-3.5 text-sm font-semibold text-white hover:bg-brand-700">Request a demo</Link>
        </div>
      </section>
    </>
  );
}
