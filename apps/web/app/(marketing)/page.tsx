import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight, Bell, BrainCircuit, Building2, ChartColumn, Cloud, Cctv, Lock, MonitorPlay, ScanEye, ShieldCheck, Users,
} from "lucide-react";
import { Faq } from "@/components/marketing/blocks";
import { SolutionTabs } from "@/components/marketing/solutions";
import { INDUSTRIES } from "@/components/marketing/solutions-data";
import { DashboardPreview, HeroPhotoOverlays } from "@/components/marketing/visuals";
import { DemoRequestForm } from "@/components/marketing/DemoRequestForm";
import type { PublicPlan } from "@/components/marketing/PricingTable";
import { humanize, rupees } from "@/lib/format";

export const metadata: Metadata = {
  title: { absolute: "Lensmon AI | See. Detect. Protect. AI camera monitoring on your existing CCTV" },
  description: "Lensmon AI connects to the CCTV and NVRs you already own, alerts your team to intrusions, after-hours activity and camera failures, and shows every branch in one secure dashboard. Camera-wise monthly plans.",
};
export const dynamic = "force-dynamic";

const BRANDS = ["Hikvision", "Dahua", "CP Plus", "Uniview", "Axis", "TP-Link VIGI", "Hanwha Wisenet", "ONVIF cameras"];

/** Verified customer reviews only. The section stays hidden while this list is empty. */
const TESTIMONIALS: { quote: string; name: string; role: string; company: string }[] = [];

async function getPlans(): Promise<PublicPlan[] | null> {
  try {
    const res = await fetch(`${process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000"}/api/public/plans`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()).plans;
  } catch {
    return null;
  }
}

const container = "mx-auto max-w-7xl px-4 sm:px-6 lg:px-8";

export default async function Home() {
  const plans = await getPlans();
  const standard = (plans ?? []).filter((p) => !p.is_custom && p.price_monthly_paise != null);
  const custom = (plans ?? []).find((p) => p.is_custom);
  const teaser = [...standard.slice(0, custom ? 2 : 3), ...(custom ? [custom] : [])];

  return (
    <>
      {/* 1. Hero */}
      <section className="relative overflow-hidden bg-navy-900 text-white" style={{ colorScheme: "dark" }}>
        <Image src="/hero-kitchen.jpg" alt="" fill priority sizes="100vw" className="object-cover object-[70%_center]" />
        <div className="absolute inset-0 bg-gradient-to-r from-navy-900 via-navy-900/85 to-navy-900/10" aria-hidden />
        <div className="absolute inset-0 bg-gradient-to-t from-navy-900/80 via-transparent to-navy-900/30" aria-hidden />
        <span className="absolute bottom-14 right-4 z-10 text-[10px] text-slate-400 sm:right-6">Illustrative image, not a customer site or live feed</span>
        <div className={`relative ${container} grid items-center gap-14 pb-28 pt-20 lg:grid-cols-2 lg:pb-32 lg:pt-28`}>
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-medium text-brand-100">
              <ScanEye className="size-3.5" aria-hidden /> AI camera monitoring for Indian businesses
            </span>
            <h1 className="mt-6 text-4xl font-bold tracking-tight sm:text-5xl lg:text-[3.4rem] lg:leading-[1.08]">
              See every site.<br /><span className="text-[#5b92ff]">Detect</span> what matters.<br />Protect your business.
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-slate-300">
              Lensmon AI connects to the CCTV you already own, watches for intrusions, after-hours activity and failing cameras,
              and alerts your team with evidence they can verify, across every branch.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/register" className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-brand-600/40 hover:bg-brand-700">
                Start free trial <ArrowRight className="size-4" aria-hidden />
              </Link>
              <Link href="#demo" className="rounded-lg border border-white/25 px-6 py-3 text-sm font-semibold text-white hover:bg-white/10">Book a demo</Link>
            </div>
            <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-slate-300">
              <li>✓ Works with your existing cameras</li><li>✓ No port forwarding</li><li>✓ Camera-wise monthly plans</li>
            </ul>
          </div>
          <HeroPhotoOverlays />
        </div>
      </section>

      {/* 2. Feature strip */}
      <section className="relative z-10 -mt-10">
        <div className={container}>
          <ul className="grid gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 shadow-xl shadow-navy-900/10 sm:grid-cols-2 lg:grid-cols-5">
            {[
              { icon: MonitorPlay, t: "Real-time monitoring", b: "Live grids for every branch" },
              { icon: BrainCircuit, t: "AI analytics", b: "Rules per camera and zone" },
              { icon: ShieldCheck, t: "Safety & compliance", b: "Security today, hygiene in pilot" },
              { icon: ChartColumn, t: "Actionable insights", b: "Reports, uptime, history" },
              { icon: Cloud, t: "Cloud + Edge", b: "Secure on-site gateway" },
            ].map(({ icon: Icon, t, b }) => (
              <li key={t} className="flex items-center gap-3 bg-white p-5">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><Icon className="size-5" aria-hidden /></span>
                <span><span className="block text-sm font-semibold text-navy-900">{t}</span><span className="block text-xs text-slate-500">{b}</span></span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Camera brands */}
      <section aria-labelledby="works-with" className={`${container} pt-16`}>
        <h2 id="works-with" className="text-center text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Works with the cameras and NVRs you already have</h2>
        <ul className="mt-5 flex flex-wrap justify-center gap-x-9 gap-y-3 text-base font-semibold text-slate-400">
          {BRANDS.map((b) => <li key={b}>{b}</li>)}
        </ul>
      </section>

      {/* 3. Product dashboard */}
      <section className={`${container} py-24`}>
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-sm font-semibold text-brand-600">The platform</p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-navy-900 sm:text-4xl">Every camera, alert and branch in one dashboard</h2>
          <p className="mt-4 text-slate-600">Live monitoring, AI alerts, camera health, incident history and reports, for your team and your branches, with the right access for each person.</p>
        </div>
        <div className="mt-14"><DashboardPreview /></div>
        <ul className="mx-auto mt-16 grid max-w-5xl gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { icon: Cctv, t: "Multi-branch cameras", b: "Organise cameras by site and import whole NVRs in one step." },
            { icon: Bell, t: "Real-time alerts", b: "Snapshot, confidence and a clear reason, by app and email." },
            { icon: ChartColumn, t: "Incident history & reports", b: "Daily to monthly reports, exportable to PDF, Excel and CSV." },
            { icon: Users, t: "Roles & permissions", b: "Company admins, branch managers and viewers, each with their own login." },
          ].map(({ icon: Icon, t, b }) => (
            <li key={t}>
              <Icon className="size-6 text-brand-600" aria-hidden />
              <h3 className="mt-3 font-semibold text-navy-900">{t}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{b}</p>
            </li>
          ))}
        </ul>
      </section>

      {/* How it works */}
      <section className="bg-brand-50">
        <div className={`${container} py-24`}>
          <div className="max-w-2xl">
            <p className="text-sm font-semibold text-brand-600">How it works</p>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-navy-900">Live on your own cameras, no new hardware</h2>
          </div>
          <ol className="mt-12 grid gap-6 md:grid-cols-3">
            {[
              { t: "Connect your cameras", b: "Install the small Lensmon Edge app on any always-on PC at the site, then import every channel of your NVR in one go. Only outgoing connections, so no port forwarding." },
              { t: "Choose what to watch for", b: "Set AI rules per camera: restricted zones, after-hours presence, vehicles, loitering or camera tampering, each with its own schedule and priority." },
              { t: "Act on verified alerts", b: "Alerts arrive with a snapshot and a confidence score. Your team verifies or dismisses each one, and every action is logged." },
            ].map(({ t, b }, i) => (
              <li key={t} className="rounded-2xl border border-brand-100 bg-white p-7 shadow-sm">
                <span className="flex size-9 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">{i + 1}</span>
                <h3 className="mt-5 text-lg font-semibold text-navy-900">{t}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{b}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Solutions */}
      <section className={`${container} py-24`}>
        <div className="max-w-2xl">
          <p className="text-sm font-semibold text-brand-600">Solutions</p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-navy-900">Choose the outcome you need</h2>
          <p className="mt-3 text-slate-600">Start with what matters at each site, and add more as you go.</p>
        </div>
        <div className="mt-10"><SolutionTabs /></div>
      </section>

      {/* 4. Industries */}
      <section className="bg-brand-50">
        <div className={`${container} py-24`}>
          <div className="mx-auto max-w-2xl text-center">
            <p className="text-sm font-semibold text-brand-600">Industries</p>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-navy-900">Built for Indian multi-site businesses</h2>
          </div>
          <ul className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {INDUSTRIES.map(({ icon: Icon, name, body }) => (
              <li key={name} className="rounded-2xl border border-brand-100 bg-white p-6 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
                <span className="flex size-11 items-center justify-center rounded-xl bg-brand-600 text-white"><Icon className="size-5" aria-hidden /></span>
                <h3 className="mt-4 font-semibold text-navy-900">{name}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{body}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* 5. Pricing */}
      <section className={`${container} py-24`}>
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-sm font-semibold text-brand-600">Pricing</p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-navy-900">Pay for the cameras you connect</h2>
          <p className="mt-3 text-slate-600">Monthly plans by number of cameras. Every plan includes live monitoring, AI alerts and camera health. GST extra.</p>
        </div>
        {teaser.length > 0 ? (
          <ul className={`mx-auto mt-12 grid max-w-5xl gap-6 ${teaser.length >= 3 ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
            {teaser.map((p, i) => {
              const hl = i === 1 && !p.is_custom;
              return (
                <li key={p.code} className={`flex flex-col rounded-2xl border p-7 ${hl ? "border-brand-600 bg-navy-900 text-white shadow-xl shadow-brand-600/20" : "border-slate-200 bg-white shadow-sm"}`}>
                  <div className="flex items-center justify-between">
                    <h3 className={`text-lg font-semibold ${hl ? "text-white" : "text-navy-900"}`}>{p.name}</h3>
                    {hl && <span className="rounded-full bg-brand-600 px-2.5 py-0.5 text-[11px] font-semibold text-white">Popular</span>}
                  </div>
                  <p className={`mt-1 text-sm ${hl ? "text-slate-300" : "text-slate-500"}`}>{p.camera_limit ? `Up to ${p.camera_limit} cameras` : "Any number of cameras"}</p>
                  <div className="mt-6">
                    {p.is_custom || p.price_monthly_paise == null
                      ? <span className="text-3xl font-bold">Custom</span>
                      : <><span className="text-4xl font-bold tabular-nums">{rupees(p.price_monthly_paise)}</span><span className={hl ? "text-slate-300" : "text-slate-500"}>/month</span></>}
                  </div>
                  <ul className={`mt-6 flex-1 space-y-2 text-sm ${hl ? "text-slate-200" : "text-slate-600"}`}>
                    {p.features.slice(0, 5).map((f) => <li key={f} className="flex gap-2"><span className={hl ? "text-[#5b92ff]" : "text-brand-600"}>✓</span>{humanize(f)}</li>)}
                  </ul>
                  <Link href={p.is_custom ? "/contact" : `/register?plan=${p.code}`}
                    className={`mt-7 rounded-lg px-4 py-2.5 text-center text-sm font-semibold ${hl ? "bg-brand-600 text-white hover:bg-brand-700" : p.is_custom ? "border border-slate-300 text-navy-900 hover:border-brand-600 hover:text-brand-600" : "bg-brand-50 text-brand-600 hover:bg-brand-100"}`}>
                    {p.is_custom ? "Contact sales" : p.trial_days ? `Start ${p.trial_days}-day free trial` : "Get started"}
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-10 text-center text-sm text-slate-600">Plans from ₹999/month for 4 cameras.</p>
        )}
        <p className="mt-8 text-center"><Link href="/pricing" className="text-sm font-semibold text-brand-600 hover:text-brand-700">Compare all plans →</Link></p>
      </section>

      {/* 6. Testimonials: verified reviews only, hidden until there are some */}
      {TESTIMONIALS.length > 0 && (
        <section className="bg-brand-50">
          <div className={`${container} py-24`}>
            <h2 className="text-center text-3xl font-bold tracking-tight text-navy-900">What our customers say</h2>
            <ul className="mt-12 grid gap-6 md:grid-cols-3">
              {TESTIMONIALS.map((t) => (
                <li key={t.name} className="rounded-2xl border border-brand-100 bg-white p-7 shadow-sm">
                  <p className="text-slate-700">&ldquo;{t.quote}&rdquo;</p>
                  <p className="mt-5 text-sm font-semibold text-navy-900">{t.name}</p>
                  <p className="text-xs text-slate-500">{t.role}, {t.company}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {/* Trust */}
      <section className="border-y border-slate-200 bg-white">
        <div className={`${container} grid gap-12 py-24 lg:grid-cols-2`}>
          <div>
            <p className="text-sm font-semibold text-brand-600">Security & privacy</p>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-navy-900">Built for trust from day one</h2>
            <p className="mt-4 max-w-md leading-relaxed text-slate-600">
              Surveillance data is sensitive. Each company&apos;s cameras, alerts and evidence stay isolated, encrypted and under its control.
            </p>
            <Link href="/privacy" className="mt-6 inline-block text-sm font-semibold text-brand-600 hover:text-brand-700">Read our privacy approach →</Link>
          </div>
          <ul className="grid gap-4 sm:grid-cols-2">
            {[
              { icon: Lock, t: "Strict company isolation", b: "Enforced in the database itself, not just the app." },
              { icon: ShieldCheck, t: "Encrypted credentials", b: "Camera passwords are encrypted and never shown again." },
              { icon: ScanEye, t: "No facial recognition", b: "We detect objects and events, not identities." },
              { icon: Building2, t: "Two-factor sign-in", b: "Protect admin accounts with an authenticator app." },
            ].map(({ icon: Icon, t, b }) => (
              <li key={t} className="rounded-2xl border border-slate-200 bg-brand-50/50 p-5">
                <Icon className="size-5 text-brand-600" aria-hidden />
                <div className="mt-3 text-sm font-semibold text-navy-900">{t}</div>
                <div className="mt-1 text-sm text-slate-600">{b}</div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* FAQ */}
      <section className="mx-auto max-w-3xl px-4 py-24 sm:px-6">
        <h2 className="text-center text-3xl font-bold tracking-tight text-navy-900">Questions we hear most</h2>
        <div className="mt-10">
          <Faq items={[
            { q: "Do I need to buy new cameras or hardware?", a: "No. Lensmon AI works with the IP cameras and NVRs you already have. At each site, a small Lensmon Edge app runs on any always-on Windows or Linux PC on the same network as your recorder." },
            { q: "Which camera brands work?", a: <>Most IP cameras and NVRs that offer RTSP or ONVIF, including Hikvision, Dahua, CP Plus, Uniview, Axis, TP-Link VIGI and Hanwha. <Link href="/camera-compatibility" className="font-medium text-brand-600">See camera compatibility</Link>.</> },
            { q: "Do I have to open ports on my router?", a: "No. The Edge app only makes outgoing connections, so your recorder is never exposed to the internet." },
            { q: "Does Lensmon record my footage?", a: "Your recordings stay on your NVR. Lensmon keeps alert snapshots as evidence for the period your plan and settings allow." },
            { q: "Do you use facial recognition?", a: "No. Lensmon detects objects and events, such as a person in a zone or a covered camera. It does not identify people." },
            { q: "How accurate is the AI?", a: "It depends on camera position, lighting and resolution, so we do not quote a single figure. Every alert shows its confidence, and your team can mark false alarms." },
            { q: "How does billing work?", a: <>Monthly plans by number of cameras, billed in rupees with GST invoices. <Link href="/pricing" className="font-medium text-brand-600">See pricing</Link>.</> },
          ]} />
        </div>
      </section>

      {/* 7. Closing CTA with demo form */}
      <section id="demo" className="scroll-mt-16 bg-navy-900 text-white" style={{ colorScheme: "dark" }}>
        <div className={`${container} grid gap-12 py-24 lg:grid-cols-2`}>
          <div>
            <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">See Lensmon AI on your own cameras</h2>
            <p className="mt-4 max-w-md text-lg text-slate-300">Start a free trial today, or tell us about your sites and we&apos;ll set up a guided demo on your own CCTV within one business day.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/register" className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-6 py-3 text-sm font-semibold text-white hover:bg-brand-700">Start free trial <ArrowRight className="size-4" aria-hidden /></Link>
              <Link href="/pricing" className="rounded-lg border border-white/25 px-6 py-3 text-sm font-semibold text-white hover:bg-white/10">View pricing</Link>
            </div>
          </div>
          <div className="rounded-2xl border border-white/10 bg-navy-800/70 p-6 sm:p-8">
            <h3 className="mb-5 text-lg font-semibold">Book a demo</h3>
            <DemoRequestForm />
          </div>
        </div>
      </section>
    </>
  );
}
