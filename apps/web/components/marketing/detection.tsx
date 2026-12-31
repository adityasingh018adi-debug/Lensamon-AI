import Image from "next/image";
import { Bell, CheckCircle2, CircleAlert, Clock3, WifiOff } from "lucide-react";
import { STATUS_LABEL, type Box, type Feature, type FeatureStatus } from "./hospitality-data";

const BOX = { red: "border-[#ff4d4f]", green: "border-[#22c55e]", blue: "border-[#5b78ff]" };
const TAG = { red: "bg-[#c81e1e]", green: "bg-[#0f7a37]", blue: "bg-brand-600" };

/** Detection boxes over a photo. Positions are percentages, so the parent must keep the photo's 3:2 shape. */
export function DetectionBoxes({ boxes, small = false }: { boxes: Box[]; small?: boolean }) {
  return boxes.map((b, i) => (
    <span key={b.label + i} aria-hidden className={`lm-box absolute rounded-sm border-2 ${BOX[b.tone]}`}
      style={{ left: `${b.x}%`, top: `${b.y}%`, width: `${b.w}%`, height: `${b.h}%`, animationDelay: `${0.5 + i * 0.35}s` }}>
      <span className={`absolute ${b.x > 80 ? "right-[-2px]" : "left-[-2px]"} whitespace-nowrap rounded-sm px-1.5 py-0.5 font-medium text-white ${small ? "text-[10px]" : "text-[11px]"} ${b.y < 10 ? "top-0" : "bottom-full"} ${TAG[b.tone]}`}>{b.label}</span>
    </span>
  ));
}

export function StatusBadge({ status }: { status: FeatureStatus }) {
  const Icon = status === "live" ? CheckCircle2 : status === "review" ? CircleAlert : Clock3;
  const tone = status === "live" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : status === "review" ? "border-amber-300 bg-amber-50 text-amber-900" : "border-slate-300 bg-slate-100 text-slate-700";
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${tone}`}><Icon className="size-3.5 shrink-0" aria-hidden />{STATUS_LABEL[status]}</span>;
}

export function FeatureVisual({ feature, small = false, sizes }: { feature: Feature; small?: boolean; sizes: string }) {
  return (
    <div className="group relative aspect-[3/2] overflow-hidden bg-navy-950">
      <Image src={feature.photo} alt="" fill sizes={sizes} className={`object-cover ${feature.offline ? "opacity-20 blur-sm grayscale" : ""}`} />
      {feature.offline && (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm font-medium text-white"><WifiOff className="size-8 text-[#ff8a8a]" aria-hidden />No video from this camera</span>
      )}
      <DetectionBoxes boxes={feature.boxes} small={small} />
    </div>
  );
}

export function AlertExample({ feature }: { feature: Feature }) {
  return (
    <div className="flex items-start gap-3 lm-slab rounded-xl border border-slate-200 bg-white p-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-red-50 text-[#c81e1e]"><Bell className="size-4" aria-hidden /></span>
      <span className="text-xs">
        <span className="block text-[11px] text-slate-600">{feature.status === "live" ? "Example alert" : feature.status === "review" ? "Example from the hygiene page" : "Example alert, once released"}</span>
        <span className="block text-sm font-semibold text-navy-900">{feature.alert.title}</span>
        <span className="block text-slate-600">{feature.alert.meta}</span>
      </span>
    </div>
  );
}
