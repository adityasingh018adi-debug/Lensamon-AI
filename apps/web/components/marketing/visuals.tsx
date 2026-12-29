import { Bell, Building2, Cctv, CheckCircle2, CircleAlert, ScanEye, WifiOff } from "lucide-react";

/**
 * Illustrations for the public site. They are drawn, not captured: each one is labelled as an illustration or as
 * sample data where it is shown, so nobody takes it for a live feed or a real customer's numbers.
 */

/** Hero: an illustrated camera view with detection boxes. The mask check is marked as in pilot. */
export function HeroCameraScene() {
  return (
    <figure className="relative">
      <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-navy-800 shadow-2xl shadow-black/40">
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-2"><Cctv className="size-3.5 text-brand-100" aria-hidden />Loading Bay · Warehouse</span>
          <span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-good" />Online</span>
        </div>
        <div className="relative aspect-[16/10]">
          {/* Scene: floor, racks, door, drawn with gradients */}
          <svg viewBox="0 0 640 400" className="absolute inset-0 size-full" aria-hidden>
            <defs>
              <linearGradient id="hc-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#14306a" /><stop offset="1" stopColor="#0a1d45" /></linearGradient>
              <linearGradient id="hc-floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#1b3a78" /><stop offset="1" stopColor="#0b1f4a" /></linearGradient>
            </defs>
            <rect width="640" height="400" fill="url(#hc-sky)" />
            <polygon points="0,250 640,230 640,400 0,400" fill="url(#hc-floor)" />
            {[60, 150, 240].map((x) => (
              <g key={x} opacity=".55">
                <rect x={x} y="70" width="70" height="175" fill="none" stroke="#5f86d6" strokeWidth="2" />
                {[110, 150, 190].map((y) => <line key={y} x1={x} y1={y} x2={x + 70} y2={y} stroke="#5f86d6" strokeWidth="2" />)}
              </g>
            ))}
            <rect x="470" y="60" width="120" height="175" fill="#0e2659" stroke="#5f86d6" strokeOpacity=".6" strokeWidth="2" />
            {/* people silhouettes */}
            <g fill="#a9c2f2" opacity=".85">
              <circle cx="372" cy="150" r="14" /><rect x="356" y="166" width="32" height="80" rx="12" />
              <circle cx="520" cy="160" r="12" /><rect x="506" y="174" width="28" height="68" rx="10" />
            </g>
            {/* restricted zone */}
            <polygon points="440,240 630,232 630,330 430,340" fill="#0755f5" fillOpacity=".12" stroke="#4d93ff" strokeDasharray="6 5" strokeWidth="2" />
          </svg>
          <div className="absolute left-[54%] top-[30%] h-[36%] w-[11%] rounded border-2 border-brand-100">
            <span className="absolute -top-6 left-0 whitespace-nowrap rounded bg-brand-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">Person · 0.91</span>
          </div>
          <div className="absolute left-[77%] top-[33%] h-[30%] w-[9%] rounded border-2 border-critical">
            <span className="absolute -bottom-6 right-0 whitespace-nowrap rounded bg-critical px-1.5 py-0.5 text-[10px] font-semibold text-white">Restricted zone</span>
          </div>
          <div className="lm-scan absolute inset-x-0 top-1/2 h-px bg-gradient-to-r from-transparent via-brand-100 to-transparent" />
          <div className="absolute right-3 top-3 rounded-md bg-navy-950/80 px-2 py-1 text-[10px] text-slate-300">Mask check · <span className="text-amber-300">in pilot</span></div>
        </div>
      </div>
      <div className="absolute -bottom-6 -left-4 hidden w-64 rounded-xl border border-slate-200 bg-white p-3 text-navy-text shadow-xl sm:block">
        <div className="flex items-start gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-red-50 text-critical"><Bell className="size-4" aria-hidden /></span>
          <div className="text-xs">
            <div className="font-semibold">Person in restricted zone</div>
            <div className="mt-0.5 text-slate-500">Loading Bay · just now · 91% confidence</div>
          </div>
        </div>
      </div>
      <figcaption className="mt-3 text-right text-[11px] text-slate-400 sm:mt-4">Illustration, not a live camera feed.</figcaption>
    </figure>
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
