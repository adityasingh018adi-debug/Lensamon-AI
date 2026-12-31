import Image from "next/image";
import Link from "next/link";
import {
  Bell, Camera, Check, ChefHat, ChartColumn, CircleAlert, CreditCard, FileSpreadsheet, FileText, History, LayoutDashboard,
  MonitorPlay, Settings, ShieldCheck, Siren, Sparkles, Store,
} from "lucide-react";
import { StatusBadge } from "./detection";
import { INDUSTRY_CARDS, KITCHEN_ALERTS, KITCHEN_AREAS, TEMPERATURE_ICON, type AreaState } from "./hospitality-data";
import type { ReactNode } from "react";

export const container = "mx-auto max-w-7xl px-4 sm:px-6 lg:px-8";

export function SectionHead({ title, children, dark = false }: { title: string; children?: ReactNode; dark?: boolean }) {
  return (
    <div className="lm-reveal max-w-2xl">
      <h2 className={`text-3xl font-bold tracking-tight sm:text-4xl ${dark ? "text-white" : "text-navy-900"}`}>{title}</h2>
      {children && <p className={`mt-4 text-lg leading-relaxed ${dark ? "text-slate-300" : "text-slate-600"}`}>{children}</p>}
    </div>
  );
}

export function IndustryCards({ linked = true }: { linked?: boolean }) {
  return (
    <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
      {INDUSTRY_CARDS.map((c) => (
        <li key={c.id} id={linked ? undefined : c.id} data-tilt className="lm-reveal group relative flex scroll-mt-24 flex-col overflow-hidden lm-slab rounded-2xl border border-slate-200 bg-white shadow-sm transition-shadow duration-300 hover:shadow-xl hover:shadow-navy-900/15">
          <div className="relative aspect-[4/3] overflow-hidden">
            <Image src={c.photo} alt="" fill sizes="(min-width: 1024px) 300px, (min-width: 640px) 50vw, 100vw" className="object-cover transition-transform duration-700 ease-out group-hover:scale-[1.06]" />
          </div>
          <div className="flex flex-1 flex-col p-5">
            <h3 className="text-lg font-semibold leading-snug text-navy-900">{linked ? <Link href={`/solutions#${c.id}`} className="after:absolute after:inset-0">{c.name}</Link> : c.name}</h3>
            <p className="mt-1.5 text-sm text-slate-600">{c.body}</p>
            <ul className="mt-4 space-y-2 text-sm text-slate-700">
              {c.points.map((p) => <li key={p} className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden />{p}</li>)}
            </ul>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Product preview, filled with sample data and labelled so. */
export function HospitalityDashboard() {
  const nav = [
    [LayoutDashboard, "Overview"], [MonitorPlay, "Live monitoring"], [Store, "Outlets"], [ChefHat, "Central kitchen"], [Sparkles, "Hygiene monitoring"], [Bell, "AI alerts"],
    [Siren, "Incidents"], [ChartColumn, "Reports"], [Camera, "Camera management"], [CreditCard, "Subscription"], [Settings, "Settings"],
  ] as const;
  const stats = [["Total cameras", "32"], ["Active cameras", "31"], ["Offline cameras", "1"], ["Total outlets", "5"], ["Central kitchen", "12 cameras"], ["Today's incidents", "5"]];
  const feeds = [["Central kitchen, packing", "central"], ["Outlet 02, kitchen", "restaurant"], ["Outlet 01, counter", "cafe"], ["Central kitchen, dispatch", "dispatch"]];
  const alerts = [["Person in restricted zone", "Central kitchen, cold room", "2:14 pm", "bg-[#c81e1e]"], ["Hygiene photo: no hairnet", "Outlet 02, kitchen", "1:00 pm", "bg-warning"], ["Camera offline", "Outlet 03, kitchen", "11:20 am", "bg-slate-400"], ["Vehicle at dispatch bay", "Central kitchen, bay 2", "4:40 am", "bg-brand-600"], ["Person detected after hours", "Outlet 04, store room", "12:48 am", "bg-[#c81e1e]"]];
  const branches: [string, number][] = [["Central kitchen", 94], ["Outlet 01", 100], ["Outlet 02", 88], ["Outlet 03", 75], ["Outlet 04", 100], ["Outlet 05", 100]];
  const week = [82, 86, 84, 91, 89, 95, 93];
  const card = "lm-slab rounded-xl border border-slate-200 bg-white p-3.5";
  return (
    <figure>
      <div className="lm-stand overflow-hidden rounded-2xl border border-white/15 bg-[#eceef1] text-navy-text shadow-2xl shadow-black/40">
        <div className="grid lg:grid-cols-[200px_1fr]">
          <div className="hidden bg-white p-3 lg:block">
            <ul className="space-y-0.5 text-[13px]">
              {nav.map(([Icon, label], n) => (
                <li key={label} className={`flex items-center gap-2.5 rounded-lg px-3 py-2 ${n === 0 ? "bg-brand-600 font-medium text-white" : "text-slate-600"}`}><Icon className="size-4" aria-hidden />{label}</li>
              ))}
            </ul>
          </div>
          <div className="space-y-3 p-3 sm:p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-navy-900">Overview, all locations</span>
              <span className="rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900">Demo, sample data</span>
            </div>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
              {stats.map(([k, v]) => <div key={k} className={card}><dt className="text-xs text-slate-600">{k}</dt><dd className="mt-1 text-lg font-semibold tabular-nums text-navy-900">{v}</dd></div>)}
            </dl>
            <div className="grid gap-3 xl:grid-cols-5">
              <div className={`${card} xl:col-span-3`}>
                <div className="mb-2.5 text-xs font-semibold text-navy-900">Live camera feeds</div>
                <div className="grid grid-cols-2 gap-2">
                  {feeds.map(([label, src]) => (
                    <div key={label} className="relative aspect-video overflow-hidden rounded-lg bg-navy-950">
                      <Image src={`/hospitality/${src}.jpg`} alt="" fill sizes="300px" className="object-cover" />
                      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-2 pb-1.5 pt-5 text-[11px] text-white">{label}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className={`${card} xl:col-span-2`}>
                <div className="text-xs font-semibold text-navy-900">Recent alerts</div>
                <ul className="mt-2 divide-y divide-slate-100">
                  {alerts.map(([t, w, at, tone]) => (
                    <li key={t} className="flex gap-2.5 py-2.5 text-xs"><span className={`mt-1 size-2 shrink-0 rounded-full ${tone}`} /><span className="flex-1"><span className="block font-medium text-navy-900">{t}</span><span className="text-slate-600">{w}</span></span><span className="text-slate-600">{at}</span></li>
                  ))}
                </ul>
              </div>
            </div>
            <div className="grid gap-3 xl:grid-cols-5">
              <div className={`${card} xl:col-span-2`}>
                <div className="text-xs font-semibold text-navy-900">Compliance overview</div>
                <div className="text-xs text-slate-600">Hygiene checks done, last 7 days</div>
                <div className="mt-3 flex h-24 items-end gap-2">
                  {week.map((v, n) => (
                    <div key={n} className="flex h-full flex-1 flex-col justify-end text-center text-[10px] tabular-nums text-slate-600">{v}%<div className="lm-grow-y mt-1 rounded-t bg-brand-600" style={{ height: `${(v - 60) * 2}%`, animationDelay: `${n * 70}ms` }} /></div>
                  ))}
                </div>
                <div className="mt-1 text-[10px] text-slate-600">Bars start at 60%</div>
              </div>
              <div className={`${card} xl:col-span-3`}>
                <div className="text-xs font-semibold text-navy-900">Branch performance</div>
                <div className="text-xs text-slate-600">Hygiene checks done today</div>
                <ul className="mt-2.5 space-y-2">
                  {branches.map(([n, v]) => (
                    <li key={n} className="grid grid-cols-[100px_1fr_36px] items-center gap-3 text-xs"><span className="text-slate-700">{n}</span><span className="h-2 overflow-hidden rounded-full bg-brand-100"><span className="lm-grow-x block h-full rounded-full bg-brand-600" style={{ width: `${v}%` }} /></span><span className="text-right tabular-nums text-navy-900">{v}%</span></li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
      <figcaption className="mt-4 text-center text-sm text-slate-300">Design preview with sample data and illustrative pictures. Menu names in the app can differ slightly.</figcaption>
    </figure>
  );
}

const STATE: Record<AreaState, string> = { ok: "bg-emerald-600", due: "bg-amber-500", alert: "bg-[#c81e1e]" };

export function CentralKitchen() {
  const Temp = TEMPERATURE_ICON;
  return (
    <div className="grid gap-8 lg:grid-cols-3">
      <div className="lm-reveal lg:col-span-2">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-semibold text-navy-900">Status by area</h3>
          <span className="rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900">Demo, sample data</span>
        </div>
        <ul className="mt-4 grid gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 sm:grid-cols-2 lg:grid-cols-3">
          {KITCHEN_AREAS.map(({ icon: Icon, name, watch, state, note }) => (
            <li key={name} className="bg-white p-5">
              <div className="flex items-center gap-2.5 font-semibold text-navy-900"><Icon className="size-5 text-brand-600" aria-hidden />{name}</div>
              <p className="mt-1.5 text-sm text-slate-600">{watch}</p>
              <p className="mt-3 flex items-center gap-2 text-sm font-medium text-navy-text"><span className={`size-2.5 rounded-full ${STATE[state]}`} aria-hidden />{note}</p>
            </li>
          ))}
        </ul>
        <div className="mt-6 rounded-2xl bg-brand-50 p-5 text-sm leading-relaxed text-slate-700">
          <p className="flex items-center gap-2 font-semibold text-navy-900"><Temp className="size-5 text-brand-600" aria-hidden />Temperature comes from sensors, not cameras</p>
          <p className="mt-2">Today your team logs fridge, freezer and cooking temperatures in Lensmon, and readings outside your limits are flagged. Automatic readings from IoT sensors are planned.</p>
        </div>
      </div>
      <div className="lm-reveal">
        <div>
          <h3 className="font-semibold text-navy-900">What Lensmon tells you about</h3>
          <ul className="mt-4 space-y-4">
            {KITCHEN_ALERTS.map(({ icon: Icon, title, status }) => (
              <li key={title} className="flex gap-3"><Icon className="mt-0.5 size-5 shrink-0 text-brand-600" aria-hidden /><span><span className="mb-1.5 block text-sm font-medium text-navy-900">{title}</span><StatusBadge status={status} /></span></li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

export function ReportsSection() {
  const rows = [["31 Dec, 2:14 pm", "Central kitchen", "Cold room", "Restricted zone entry", "Resolved", "coldroom"], ["31 Dec, 1:00 pm", "Outlet 02", "Kitchen", "Hygiene: no hairnet", "Note added", "restaurant"], ["31 Dec, 4:40 am", "Central kitchen", "Bay 2", "Vehicle at dispatch bay", "Acknowledged", "dispatch"]];
  const items: [string, string, boolean][] = [
    ["Daily hygiene summary", "Photo checks, checklists and temperature logs for the day.", true],
    ["Outlet and central kitchen compliance", "Filter any report by location.", true],
    ["Incident history", "Every alert with its date, time, location, camera and snapshot.", true],
    ["Camera availability", "Uptime and outages for each camera and outlet.", true],
    ["Acknowledgement and corrective action", "Who responded, when, and the note they left.", true],
    ["Repeated violations", "Automatic grouping of repeat problems by outlet.", false],
  ];
  return (
    <div className="grid items-start gap-10 lg:grid-cols-5">
      <ul className="lm-reveal space-y-5 lg:col-span-2">
        {items.map(([t, b, live]) => (
          <li key={t} className="flex gap-3">
            {live ? <Check className="mt-0.5 size-5 shrink-0 text-brand-600" aria-hidden /> : <CircleAlert className="mt-0.5 size-5 shrink-0 text-slate-500" aria-hidden />}
            <span><span className="font-semibold text-navy-900">{t}{!live && <span className="font-normal text-slate-600"> (planned)</span>}</span><span className="mt-0.5 block text-sm text-slate-600">{b}</span></span>
          </li>
        ))}
      </ul>
      <figure className="lm-reveal overflow-hidden lm-slab rounded-2xl border border-slate-200 bg-white shadow-xl shadow-navy-900/10 lg:col-span-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <span className="font-semibold text-navy-900">Incident report</span>
          <span className="flex items-center gap-2 text-xs font-medium text-slate-700"><span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2 py-1"><FileText className="size-3.5" aria-hidden />PDF</span><span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2 py-1"><FileSpreadsheet className="size-3.5" aria-hidden />Excel</span></span>
        </div>
        <ul className="divide-y divide-slate-100">
          {rows.map(([at, loc, cam, what, st, src]) => (
            <li key={at} className="flex items-center gap-4 px-5 py-4 text-sm">
              <span className="relative aspect-[3/2] w-20 shrink-0 overflow-hidden rounded-md bg-navy-950 sm:w-24"><Image src={`/hospitality/${src}.jpg`} alt="" fill sizes="96px" className="object-cover" /></span>
              <span className="min-w-0 flex-1"><span className="block font-medium text-navy-900">{what}</span><span className="block text-xs text-slate-600">{loc}, {cam}</span><span className="block text-xs text-slate-600">{at}</span></span>
              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-slate-700"><History className="size-3.5" aria-hidden />{st}</span>
            </li>
          ))}
        </ul>
        <figcaption className="border-t border-slate-200 bg-brand-50/60 px-5 py-3 text-xs text-slate-700">Sample data. In the app, snapshots open from the alert and are deleted when your retention period ends.</figcaption>
      </figure>
    </div>
  );
}

export function TrustSection() {
  const items = [
    ["Secure customer accounts", "Two-factor sign-in and automatic lockout after repeated wrong passwords."],
    ["Customer data isolation", "Each company's data is separated inside the database itself."],
    ["Camera access permissions", "Choose exactly which cameras each person can see."],
    ["Role-based access", "Owner, admins, location managers, supervisors and viewers. Each person sees only what you allow."],
    ["Video privacy controls", "No facial recognition and no audio recording."],
    ["Data retention you set", "Recordings stay on your recorder. Snapshots are deleted on your schedule."],
    ["Cloud and on-premise", "Cloud by default, with a small app on site. On-premise by arrangement."],
  ];
  return (
    <div className="grid gap-12 lg:grid-cols-5">
      <div className="lg:col-span-2">
        <SectionHead title="Trust and privacy for your staff and guests" />
        <p className="lm-reveal mt-6 flex gap-3 rounded-2xl border border-brand-100 bg-brand-50 p-5 text-sm leading-relaxed text-navy-text"><ShieldCheck className="mt-0.5 size-5 shrink-0 text-brand-600" aria-hidden />Cameras must never be placed in toilets, changing rooms or other private areas. Our terms do not allow it.</p>
        <Link href="/privacy" className="mt-6 inline-block text-sm font-semibold text-brand-600 hover:text-brand-700">Read the privacy policy</Link>
      </div>
      <dl className="lm-reveal grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:col-span-3">
        {items.map(([t, b]) => <div key={t} className="border-t border-slate-200 pt-4"><dt className="font-semibold text-navy-900">{t}</dt><dd className="mt-1 text-sm leading-relaxed text-slate-600">{b}</dd></div>)}
      </dl>
    </div>
  );
}

