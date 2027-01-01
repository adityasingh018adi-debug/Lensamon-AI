import Link from "next/link";
import Image from "next/image";
import { ArrowRight } from "lucide-react";
import { CameraScene } from "@/components/three/CameraScene";

/** Homepage hero: a live 3D kitchen. It shows only what works today (people, and entry to a closed area). */
export function KitchenHero() {
  return (
    <section className="relative overflow-hidden bg-navy-950 bg-[radial-gradient(60%_80%_at_72%_45%,#2b3059,#0d0f22_78%)] text-strong" style={{ colorScheme: "dark" }}>
      <div className="relative mx-auto max-w-7xl px-4 pt-14 sm:px-6 lg:flex lg:min-h-[700px] lg:items-center lg:px-8 lg:py-16">
        <div className="relative z-10 max-w-xl">
          <p className="lm-rise text-sm font-semibold text-brand-100">See • Detect • Protect</p>
          <h1 className="mt-4 text-[2.5rem] font-bold leading-[1.06] tracking-tight sm:text-6xl lg:text-[3.3rem]">
            <span className="lm-rise block" style={{ animationDelay: ".1s" }}>Every Kitchen.</span>
            <span className="lm-rise block" style={{ animationDelay: ".25s" }}>Every Outlet.</span>
            <span className="lm-rise block text-[#ff9a7c]" style={{ animationDelay: ".4s" }}>Smarter Monitoring.</span>
          </h1>
          <p className="lm-rise mt-6 max-w-md text-lg leading-relaxed text-slate-200" style={{ animationDelay: ".55s" }}>
            Turn the CCTV you already own into kitchen monitoring: people in closed areas, camera problems, hygiene checks and every outlet on one screen.
          </p>
          <div className="lm-rise mt-8 flex flex-wrap gap-3" style={{ animationDelay: ".7s" }}>
            <Link href="#demo" className="lm-btn inline-flex items-center gap-2 rounded-lg bg-brand-600 px-6 py-3.5 text-sm font-semibold text-white hover:bg-brand-700">
              Request a demo <ArrowRight className="size-4" aria-hidden />
            </Link>
            <Link href="#features" className="lm-btn rounded-lg border border-white/20 px-6 py-3.5 text-sm font-semibold text-strong">Explore features</Link>
          </div>
        </div>
      </div>
      <CameraScene scene="kitchen" className="relative h-[320px] w-full sm:h-[460px] lg:absolute lg:inset-y-0 lg:right-0 lg:h-auto lg:w-[61%]"
        poster={<Image src="/hospitality/kitchen-3d.webp" alt="" fill priority sizes="(min-width: 1024px) 64vw, 100vw" className="object-contain" />} />
      <p className="absolute bottom-3 left-4 z-10 text-xs text-slate-300 sm:left-6 lg:left-auto lg:right-56">3D illustration, not a customer camera.</p>
    </section>
  );
}
