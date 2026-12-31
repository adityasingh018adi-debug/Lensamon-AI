import Image from "next/image";
import Link from "next/link";
import { ArrowRight, Bell } from "lucide-react";
import { DetectionBoxes } from "./detection";
import type { Box } from "./hospitality-data";

const BOXES: Box[] = [
  { x: 56.5, y: 24, w: 24, h: 51, tone: "green", label: "Hairnet, mask, gloves" },
  { x: 81.5, y: 32.5, w: 14, h: 33, tone: "red", label: "No hairnet" },
];

/** Homepage hero. The scene is an illustration: automatic PPE detection is not released, and the caption says so. */
export function KitchenHero() {
  return (
    <section className="relative overflow-hidden bg-navy-950 text-white" style={{ colorScheme: "dark" }}>
      <div className="lm-stage-wrap absolute inset-x-0 bottom-0 h-[330px] overflow-hidden lg:inset-0 lg:h-auto" aria-hidden>
        <div className="lm-stage lm-zoom">
          <Image src="/hospitality/hero.jpg" alt="" fill priority sizes="(min-width: 1024px) 100vw, 500px" className="object-cover" />
          <DetectionBoxes boxes={BOXES} />
        </div>
      </div>
      <div className="absolute inset-0 hidden bg-gradient-to-r from-navy-950 via-navy-950/75 via-40% to-transparent to-65% lg:block" aria-hidden />
      <div className="absolute inset-x-0 bottom-[250px] h-[90px] bg-gradient-to-b from-navy-950 to-transparent lg:hidden" aria-hidden />
      <div className="lm-glow pointer-events-none absolute -left-40 top-0 size-[520px] rounded-full bg-brand-600/25 blur-[120px]" aria-hidden />

      <div className="relative mx-auto max-w-7xl px-4 pb-[350px] pt-14 sm:px-6 lg:flex lg:min-h-[680px] lg:items-center lg:px-8 lg:pb-32 lg:pt-20">
        <div className="max-w-xl">
          <p className="lm-rise text-sm font-semibold text-brand-100">See • Detect • Protect</p>
          <h1 className="mt-4 text-[2.5rem] font-bold leading-[1.06] tracking-tight sm:text-6xl">
            <span className="lm-rise block" style={{ animationDelay: ".1s" }}>Every Kitchen.</span>
            <span className="lm-rise block" style={{ animationDelay: ".25s" }}>Every Outlet.</span>
            <span className="lm-rise block text-[#7fa9ff]" style={{ animationDelay: ".4s" }}>Smarter Monitoring.</span>
          </h1>
          <p className="lm-rise mt-6 max-w-lg text-lg leading-relaxed text-slate-200" style={{ animationDelay: ".55s" }}>
            Transform your existing CCTV cameras into an intelligent monitoring system for kitchen hygiene, food safety, staff compliance and multi-location operations.
          </p>
          <div className="lm-rise mt-8 flex flex-wrap gap-3" style={{ animationDelay: ".7s" }}>
            <Link href="#demo" className="lm-btn inline-flex items-center gap-2 rounded-lg bg-brand-600 px-6 py-3.5 text-sm font-semibold text-white shadow-lg shadow-brand-600/40 hover:bg-brand-700">
              Request a demo <ArrowRight className="size-4" aria-hidden />
            </Link>
            <Link href="#features" className="lm-btn rounded-lg border border-white/30 bg-white/5 px-6 py-3.5 text-sm font-semibold text-white backdrop-blur hover:bg-white/15">Explore features</Link>
          </div>
        </div>
      </div>

      <div className="lm-slide absolute bottom-12 left-4 z-10 w-[270px] rounded-xl border border-white/40 bg-white/95 p-3.5 text-navy-text shadow-2xl shadow-black/40 backdrop-blur sm:left-auto sm:right-6 lg:bottom-28 lg:right-[max(2rem,calc(50vw-40rem))]" aria-hidden>
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-[#c81e1e]"><Bell className="size-4" /></span>
          <span className="text-xs text-slate-600">
            <span className="block text-sm font-semibold text-navy-900">No hairnet on prep line</span>
            Outlet 02 · Main kitchen · now
          </span>
        </div>
      </div>
      <p className="absolute bottom-2 right-4 z-10 rounded bg-navy-950/85 px-2 py-1 text-xs text-slate-100 sm:right-6 lg:bottom-16 lg:right-[max(2rem,calc(50vw-40rem))]">
        Illustration. Automatic PPE detection is in development.
      </p>
    </section>
  );
}
