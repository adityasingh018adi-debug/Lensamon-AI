"use client";
/** The path from camera to phone in 3D. An illustration: it shows no customer, camera or live number. */
import { useEffect, useRef, useState } from "react";
import type { FlowNode } from "@/components/three/flow";
import { World } from "@/components/three/World";

const STEPS: (FlowNode & { about: string })[] = [
  { id: "camera", name: "Your cameras", state: "show", about: "The CCTV you already have. Nothing new to hang on the wall." },
  { id: "pc", name: "A small PC", state: "show", about: "At your site. It reads the cameras and sends the video out safely, with no open ports." },
  { id: "server", name: "Lensmon server", state: "show", about: "Receives the video over an encrypted line and keeps each company apart." },
  { id: "ai", name: "AI", state: "show", about: "Looks at about two pictures a second from every camera and finds people and changes." },
  { id: "rules", name: "Your rules", state: "show", about: "You choose the area, the hours and what matters. Everything else stays quiet." },
  { id: "phone", name: "Your phone", state: "show", about: "An alert with a photo. Your team decides if it was real, and the rule can be improved." },
];

export function HowItWorks() {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  // 3D loads only when someone scrolls close to it.
  useEffect(() => {
    const el = box.current; if (!el) return;
    const w = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { setNear(true); w.disconnect(); } }, { rootMargin: "300px" }); w.observe(el);
    return () => w.disconnect();
  }, []);
  return (
    <div>
      <div ref={box} className="min-h-[29rem] sm:min-h-[26rem]">
        {near && <World items={STEPS.map((s) => ({ ...s, href: `#step-${s.id}` }))} load={async () => (await import("@/components/three/flow")).startFlow} className="min-h-[27rem] sm:min-h-[24rem]"
          label="Steps from camera to phone" hint="Illustration. Point at a step to read about it." legend={null} fallback={null} />}
      </div>
      <ol className="mt-8 grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.id} id={`step-${s.id}`} className="scroll-mt-28 border-t border-white/15 pt-4">
            <h3 className="font-semibold text-strong">{i + 1}. {s.name}</h3><p className="mt-1.5 text-sm leading-relaxed text-slate-300">{s.about}</p>
          </li>))}
      </ol>
    </div>
  );
}
