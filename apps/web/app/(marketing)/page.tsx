import Link from "next/link";
import { Bell, Building2, Cctv, ChartColumn, Lock, ScanEye, ShieldCheck, Users, Video, Wifi } from "lucide-react";
import { FeatureGrid } from "@/components/marketing/blocks";

function ProductIllustration() {
  const tiles = [
    { name: "Main Entrance", branch: "HQ", state: "Online", tone: "bg-good" },
    { name: "Loading Bay", branch: "Warehouse", state: "Online", tone: "bg-good" },
    { name: "Cash Counter", branch: "Store 2", state: "Unstable", tone: "bg-warning" },
    { name: "Parking", branch: "HQ", state: "Offline", tone: "bg-critical" },
  ];
  return (
    <figure className="relative mx-auto mt-14 max-w-5xl">
      <div className="rounded-2xl border border-ink-700 bg-ink-900/90 p-3 shadow-2xl shadow-accent-900/20 ring-1 ring-white/5">
        <div className="flex items-center gap-2 border-b border-ink-700 px-2 pb-3">
          <span className="size-2.5 rounded-full bg-ink-600" /><span className="size-2.5 rounded-full bg-ink-600" /><span className="size-2.5 rounded-full bg-ink-600" />
          <span className="ml-3 text-xs text-ink-400">Live monitoring · 4-camera grid</span>
        </div>
        <div className="grid grid-cols-2 gap-2 p-2">
          {tiles.map((t, i) => (
            <div key={t.name} className="relative aspect-video overflow-hidden rounded-lg border border-ink-700 bg-gradient-to-br from-ink-800 via-ink-850 to-ink-900">
              <div className="absolute inset-0 opacity-40 [background-image:linear-gradient(rgba(255,255,255,.04)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,.04)_1px,transparent_1px)] [background-size:24px_24px]" />
              {i === 0 && (
                <>
                  <div className="absolute left-[38%] top-[30%] h-[46%] w-[16%] rounded border-2 border-accent-400/90">
                    <span className="absolute -top-5 left-0 whitespace-nowrap rounded bg-accent-500 px-1.5 py-0.5 text-[10px] font-medium text-white">Person · 0.87</span>
                  </div>
                  <div className="lm-scan absolute inset-x-0 top-1/2 h-px bg-gradient-to-r from-transparent via-accent-400 to-transparent" />
                </>
              )}
              <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-ink-950/90 to-transparent px-3 py-2 text-[11px]">
                <span className="text-ink-100">{t.name} <span className="text-ink-400">· {t.branch}</span></span>
                <span className="inline-flex items-center gap-1.5 text-ink-200"><span className={`size-1.5 rounded-full ${t.tone}`} />{t.state}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
      <figcaption className="mt-3 text-center text-xs text-ink-400">Product illustration. Not a live camera feed.</figcaption>
    </figure>
  );
}

export default function Home() {
  return (
    <>
      <section className="relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(50%_60%_at_50%_0%,rgba(47,125,255,0.18),transparent)]" aria-hidden />
        <div className="relative mx-auto max-w-7xl px-4 pb-20 pt-20 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <span className="inline-flex items-center gap-2 rounded-full border border-accent-500/30 bg-accent-500/10 px-3 py-1 text-xs font-medium text-accent-300">
              <ScanEye className="size-3.5" aria-hidden /> AI camera monitoring for Indian businesses
            </span>
            <h1 className="mt-6 text-4xl font-semibold tracking-tight text-white sm:text-5xl">
              Every camera. Every site.<br className="hidden sm:block" /> One intelligent view.
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-lg leading-relaxed text-ink-200">
              Lensmon AI connects to the CCTV you already own, watches for the events that matter, and alerts your team
              with evidence they can verify, across every branch, from one secure dashboard.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <Link href="/contact" className="rounded-lg bg-accent-500 px-5 py-2.5 text-sm font-medium text-white hover:bg-accent-600">Request a demo</Link>
              <Link href="/pricing" className="rounded-lg border border-ink-600 bg-ink-800/60 px-5 py-2.5 text-sm font-medium text-ink-100 hover:border-ink-400">View pricing</Link>
            </div>
            <p className="mt-4 text-xs text-ink-400">Plans from ₹999/month for 4 cameras. GST extra.</p>
          </div>
          <ProductIllustration />
        </div>
      </section>

      <section className="border-y border-white/5 bg-ink-900/50">
        <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-semibold tracking-tight text-white">How it works</h2>
            <p className="mt-2 text-ink-300">No rip-and-replace. Keep your cameras and NVRs.</p>
          </div>
          <ol className="mt-10 grid gap-6 md:grid-cols-3">
            {[
              { icon: Cctv, t: "1. Connect your cameras", b: "Add RTSP or ONVIF cameras and NVR channels through a guided wizard. Cameras on your local network connect through the secure Lensmon Edge gateway, with no port forwarding." },
              { icon: ScanEye, t: "2. Choose what to watch for", b: "Set AI rules per camera: people in restricted zones, vehicles, loitering, or camera tampering, each with its own schedule, sensitivity and priority." },
              { icon: Bell, t: "3. Act on verified alerts", b: "Alerts arrive with a snapshot and a confidence score. Your team acknowledges, verifies or dismisses each one, and every action is logged." },
            ].map(({ icon: Icon, t, b }) => (
              <li key={t} className="rounded-xl border border-ink-700 bg-ink-800/60 p-6">
                <Icon className="size-6 text-accent-400" aria-hidden />
                <h3 className="mt-4 font-semibold text-white">{t}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-300">{b}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
        <h2 className="text-2xl font-semibold tracking-tight text-white">Everything a monitoring team needs</h2>
        <div className="mt-10">
          <FeatureGrid items={[
            { icon: Video, title: "Live monitoring", body: "1, 4, 9 and 16-camera grids with full-screen view, branch filters and favourites, delivered securely over WebRTC." },
            { icon: Bell, title: "AI alerts centre", body: "Prioritised alerts with cooldowns and event grouping, so one continuous event means one alert, not fifty." },
            { icon: Wifi, title: "Camera health", body: "Real reachability and stream checks for every camera, so you know which cameras are down before you need the footage." },
            { icon: Building2, title: "Multi-branch", body: "Organise cameras by site. See branch-wise health and activity at a glance." },
            { icon: Users, title: "Roles & permissions", body: "Admins manage everything; viewers see only the cameras and alerts you authorise." },
            { icon: ChartColumn, title: "Reports", body: "Daily, weekly and monthly activity, uptime and alert history, exportable to PDF, Excel and CSV." },
          ]} />
        </div>
      </section>

      <section className="surface-light">
        <div className="mx-auto grid max-w-7xl gap-12 px-4 py-20 sm:px-6 lg:grid-cols-2 lg:px-8">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-slate-900">Built for trust from day one</h2>
            <p className="mt-3 leading-relaxed text-slate-600">
              Surveillance data is sensitive. Lensmon AI is designed so each company&apos;s cameras, alerts and evidence stay
              isolated, encrypted and under its control.
            </p>
            <Link href="/privacy" className="mt-6 inline-block text-sm font-medium text-accent-600 hover:text-accent-700">Read our privacy approach →</Link>
          </div>
          <ul className="grid gap-4 sm:grid-cols-2">
            {[
              { icon: Lock, t: "Strict company isolation", b: "Enforced in the database itself, not just the app." },
              { icon: ShieldCheck, t: "Encrypted credentials", b: "Camera passwords are encrypted and never shown again after saving." },
              { icon: ScanEye, t: "No facial recognition", b: "We detect objects and events, not identities." },
              { icon: Users, t: "Human verification", b: "AI suggests; your team decides. Every alert shows its confidence." },
            ].map(({ icon: Icon, t, b }) => (
              <li key={t} className="rounded-xl border border-slate-200 bg-white p-5">
                <Icon className="size-5 text-accent-600" aria-hidden />
                <div className="mt-3 text-sm font-semibold text-slate-900">{t}</div>
                <div className="mt-1 text-sm text-slate-600">{b}</div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-20 text-center sm:px-6 lg:px-8">
        <h2 className="text-2xl font-semibold tracking-tight text-white">See Lensmon AI on your own cameras</h2>
        <p className="mx-auto mt-3 max-w-xl text-ink-300">Tell us about your sites and we&apos;ll set up a guided trial.</p>
        <Link href="/contact" className="mt-7 inline-block rounded-lg bg-accent-500 px-5 py-2.5 text-sm font-medium text-white hover:bg-accent-600">Request a demo</Link>
      </section>
    </>
  );
}
