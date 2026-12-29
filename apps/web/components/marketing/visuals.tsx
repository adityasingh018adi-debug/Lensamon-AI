import { Bell, Building2, Cctv, CheckCircle2, CircleAlert, ScanEye, WifiOff } from "lucide-react";

/**
 * Illustrations for the public site. They are drawn, not captured: each one is labelled as an illustration or as
 * sample data where it is shown, so nobody takes it for a live feed or a real customer's numbers.
 */

/**
 * Hero: overlays drawn over the background photo. The photo is an AI-generated stock-style image, not a customer site,
 * so the cards here are labelled as an example and the hygiene check is marked as in pilot.
 */
export function HeroPhotoOverlays() {
  return (
    <div className="relative hidden h-[440px] lg:block" aria-hidden>
      <div className="absolute right-[18%] top-[14%] rounded-lg border border-white/15 bg-navy-950/70 px-3 py-2 text-[11px] text-slate-200 backdrop-blur">
        <span className="inline-flex items-center gap-2"><Cctv className="size-3.5 text-brand-100" />Central Kitchen · Cam 04<span className="ml-2 inline-flex items-center gap-1"><span className="size-1.5 rounded-full bg-good" />Online</span></span>
      </div>
      <div className="absolute right-[6%] top-[42%] w-72 rounded-xl border border-slate-200 bg-white p-3.5 text-navy-text shadow-2xl shadow-black/30">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-critical"><Bell className="size-4" /></span>
          <div className="text-xs">
            <div className="text-sm font-semibold">Person in kitchen after hours</div>
            <div className="mt-0.5 text-slate-500">Central Kitchen · 11:42 pm · 91% confidence</div>
            <div className="mt-2 inline-flex rounded bg-brand-50 px-2 py-0.5 font-medium text-brand-600">Verify alert</div>
          </div>
        </div>
      </div>
      <div className="absolute bottom-[8%] right-[30%] rounded-lg border border-white/15 bg-navy-950/70 px-3 py-2 text-[11px] text-slate-200 backdrop-blur">
        <span className="inline-flex items-center gap-2"><ScanEye className="size-3.5 text-brand-100" />Cap &amp; apron check · <span className="text-amber-300">in pilot</span></span>
      </div>
    </div>
  );
}

/** Product preview in a laptop frame, filled with sample data and labelled so. */
export function DashboardPreview() {
  const stats = [
    { label: "Cameras online", value: "46 / 48", icon: CheckCircle2, tone: "text-good" },
    { label: "Open alerts", value: "3", icon: Bell, tone: "text-brand-600" },
    { label: "Cameras offline", value: "2", icon: WifiOff, tone: "text-critical" },
    { label: "Branches", value: "6", icon: Building2, tone: "text-navy-900" },
  ];
  const alerts = [
    { t: "Person in restricted zone", where: "Store room · Pune", when: "2 min ago", tone: "bg-critical" },
    { t: "Camera covered or blurred", where: "Gate 2 · Bhiwandi", when: "18 min ago", tone: "bg-warning" },
    { t: "Vehicle at loading bay after hours", where: "Bay 4 · Thane", when: "1 h ago", tone: "bg-brand-600" },
  ];
  return (
    <figure>
      <div className="mx-auto max-w-5xl">
        <div className="rounded-t-2xl border border-slate-300 bg-navy-900 p-2.5 shadow-2xl shadow-navy-900/25">
          <div className="overflow-hidden rounded-lg bg-[#f4f7fc] text-navy-text">
            <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-2.5">
              <span className="text-xs font-semibold">Dashboard</span>
              <span className="rounded bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">Demo · sample data</span>
            </div>
            <div className="grid gap-3 p-4 sm:grid-cols-4">
              {stats.map(({ label, value, icon: Icon, tone }) => (
                <div key={label} className="rounded-lg border border-slate-200 bg-white p-3">
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500"><Icon className={`size-3.5 ${tone}`} aria-hidden />{label}</div>
                  <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
                </div>
              ))}
            </div>
            <div className="grid gap-3 px-4 pb-4 lg:grid-cols-5">
              <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-white p-2 lg:col-span-3">
                {["Main gate", "Kitchen", "Store room", "Parking"].map((n, i) => (
                  <div key={n} className="relative aspect-video overflow-hidden rounded bg-gradient-to-br from-navy-800 to-navy-950">
                    {i === 2 && <div className="absolute left-[40%] top-[25%] h-1/2 w-[18%] rounded-sm border-2 border-critical" />}
                    <span className="absolute bottom-1 left-1.5 text-[9px] text-slate-200">{n}</span>
                    <ScanEye className="absolute right-1.5 top-1.5 size-3 text-brand-100/70" aria-hidden />
                  </div>
                ))}
              </div>
              <ul className="space-y-2 rounded-lg border border-slate-200 bg-white p-3 lg:col-span-2">
                <li className="text-[11px] font-semibold text-slate-500">Latest alerts</li>
                {alerts.map((a) => (
                  <li key={a.t} className="flex items-start gap-2 text-[11px]">
                    <span className={`mt-1 size-2 shrink-0 rounded-full ${a.tone}`} />
                    <span><span className="font-medium">{a.t}</span><br /><span className="text-slate-500">{a.where} · {a.when}</span></span>
                  </li>
                ))}
                <li className="flex items-center gap-1.5 pt-1 text-[10px] text-slate-500"><CircleAlert className="size-3" aria-hidden />Each alert has a snapshot and confidence</li>
              </ul>
            </div>
          </div>
        </div>
        <div className="mx-auto h-3 w-[104%] -translate-x-[2%] rounded-b-xl bg-gradient-to-b from-slate-300 to-slate-400" />
      </div>
      <figcaption className="mt-4 text-center text-xs text-slate-500">Product preview with sample data. Your dashboard shows your own sites and cameras.</figcaption>
    </figure>
  );
}
