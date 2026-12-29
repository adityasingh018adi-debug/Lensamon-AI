"use client";
import Image from "next/image";
import { useEffect, useState, type ReactNode } from "react";
import { Bell, Cctv, Pause, Play, ScanEye } from "lucide-react";

/**
 * Homepage hero: rotating background photos with example alert cards.
 * The photos are AI-generated stock-style images, not customer sites, and are labelled so. Checks that are not
 * generally available are marked "in pilot".
 */
type Slide = { src: string; camera: string; alert: string; meta: string; chip: ReactNode; position: string };

const SLIDES: Slide[] = [
  {
    src: "/hero-kitchen.jpg", camera: "Central Kitchen · Cam 04", alert: "Person in kitchen after hours",
    meta: "Central Kitchen · 11:42 pm · 91% confidence", chip: <>Cap &amp; apron check · <span className="text-amber-300">in pilot</span></>, position: "object-[70%_center]",
  },
  {
    src: "/hero-factory.jpg", camera: "Press Shop · Cam 12", alert: "Person in restricted zone",
    meta: "Press Shop · 2:14 pm · 88% confidence", chip: <>Helmet &amp; vest check · <span className="text-amber-300">in pilot</span></>, position: "object-[70%_center]",
  },
  {
    src: "/hero-warehouse.jpg", camera: "Loading Bay 2 · Cam 07", alert: "Vehicle at loading bay after hours",
    meta: "Warehouse · 1:05 am · 93% confidence", chip: <>After-hours rule · 10 pm to 6 am</>, position: "object-[75%_center]",
  },
  {
    src: "/hero-control-room.jpg", camera: "Head Office · 48 cameras", alert: "Camera offline: Gate 2",
    meta: "Bhiwandi · 4 min ago · checked automatically", chip: <>Camera health across every branch</>, position: "object-[70%_center]",
  },
];

const INTERVAL_MS = 6000;

export function HeroSlides({ children }: { children: ReactNode }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) setPaused(true);
  }, []);
  useEffect(() => {
    if (paused) return;
    const t = setInterval(() => setI((n) => (n + 1) % SLIDES.length), INTERVAL_MS);
    return () => clearInterval(t);
  }, [paused]);

  const s = SLIDES[i];
  return (
    <section className="relative overflow-hidden bg-navy-900 text-white" style={{ colorScheme: "dark" }} aria-roledescription="carousel" aria-label="Lensmon AI at work">
      {SLIDES.map((sl, n) => (
        <Image key={sl.src} src={sl.src} alt="" fill priority={n === 0} sizes="100vw"
          className={`object-cover ${sl.position} transition-opacity duration-1000 ${n === i ? "opacity-100" : "opacity-0"}`} />
      ))}
      <div className="absolute inset-0 bg-gradient-to-r from-navy-900 via-navy-900/85 to-navy-900/10" aria-hidden />
      <div className="absolute inset-0 bg-gradient-to-t from-navy-900/80 via-transparent to-navy-900/30" aria-hidden />

      <div className="relative mx-auto grid max-w-7xl items-center gap-14 px-4 pb-28 pt-20 sm:px-6 lg:grid-cols-2 lg:px-8 lg:pb-32 lg:pt-28">
        <div>{children}</div>
        <div className="relative hidden h-[440px] lg:block" aria-hidden>
          <div key={`c${i}`} className="lm-fade absolute right-[18%] top-[14%] rounded-lg border border-white/15 bg-navy-950/70 px-3 py-2 text-[11px] text-slate-200 backdrop-blur">
            <span className="inline-flex items-center gap-2"><Cctv className="size-3.5 text-brand-100" />{s.camera}<span className="ml-2 inline-flex items-center gap-1"><span className="size-1.5 rounded-full bg-good" />Online</span></span>
          </div>
          <div key={`a${i}`} className="lm-fade absolute right-[6%] top-[42%] w-72 rounded-xl border border-slate-200 bg-white p-3.5 text-navy-text shadow-2xl shadow-black/30">
            <div className="flex items-start gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-critical"><Bell className="size-4" /></span>
              <div className="text-xs">
                <div className="text-sm font-semibold">{s.alert}</div>
                <div className="mt-0.5 text-slate-500">{s.meta}</div>
                <div className="mt-2 inline-flex rounded bg-brand-50 px-2 py-0.5 font-medium text-brand-600">Verify alert</div>
              </div>
            </div>
          </div>
          <div key={`p${i}`} className="lm-fade absolute bottom-[8%] right-[30%] rounded-lg border border-white/15 bg-navy-950/70 px-3 py-2 text-[11px] text-slate-200 backdrop-blur">
            <span className="inline-flex items-center gap-2"><ScanEye className="size-3.5 text-brand-100" />{s.chip}</span>
          </div>
        </div>
      </div>

      <div className="absolute inset-x-0 bottom-14 z-10">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2">
            {SLIDES.map((sl, n) => (
              <button key={sl.src} onClick={() => { setI(n); setPaused(true); }} aria-label={`Show example ${n + 1} of ${SLIDES.length}`} aria-current={n === i}
                className={`h-1.5 rounded-full transition-all ${n === i ? "w-8 bg-white" : "w-3 bg-white/40 hover:bg-white/70"}`} />
            ))}
            <button onClick={() => setPaused(!paused)} aria-label={paused ? "Play slideshow" : "Pause slideshow"} className="ml-2 rounded p-1 text-white/70 hover:text-white">
              {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
            </button>
          </div>
          <span className="text-right text-[10px] text-slate-400">Illustrative images, not customer sites or live feeds</span>
        </div>
      </div>
    </section>
  );
}
