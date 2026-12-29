import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export function PageHero({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <section className="relative overflow-hidden border-b border-slate-200">
      <div className="absolute inset-0 bg-[radial-gradient(60%_80%_at_50%_0%,rgba(7,85,245,0.10),transparent)]" aria-hidden />
      <div className="relative mx-auto max-w-4xl px-4 py-20 text-center sm:px-6">
        <div className="text-xs font-semibold uppercase tracking-[0.18em] text-brand-600">{eyebrow}</div>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight text-navy-900 sm:text-4xl">{title}</h1>
        {children && <div className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-slate-700">{children}</div>}
      </div>
    </section>
  );
}

export function FeatureGrid({ items, light = false }: { items: { icon: LucideIcon; title: string; body: string }[]; light?: boolean }) {
  return (
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {items.map(({ icon: Icon, title, body }) => (
        <div key={title} className={light ? "rounded-xl border border-slate-200 bg-white p-6" : "rounded-xl border border-slate-200 bg-white p-6"}>
          <div className={light ? "flex size-10 items-center justify-center rounded-lg bg-brand-50 text-brand-600" : "flex size-10 items-center justify-center rounded-lg bg-brand-50 text-brand-600"}>
            <Icon className="size-5" aria-hidden />
          </div>
          <h3 className={light ? "mt-4 text-base font-semibold text-slate-900" : "mt-4 text-base font-semibold text-navy-900"}>{title}</h3>
          <p className={light ? "mt-2 text-sm leading-relaxed text-slate-600" : "mt-2 text-sm leading-relaxed text-slate-600"}>{body}</p>
        </div>
      ))}
    </div>
  );
}

export function Prose({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-14 text-[15px] leading-relaxed text-slate-700 sm:px-6 [&_h2]:mt-10 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-navy-900 [&_li]:mt-1.5 [&_p]:mt-4 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5 [&_table]:mt-4 [&_table]:w-full [&_td]:border-b [&_td]:border-slate-200 [&_td]:py-2 [&_td]:pr-4 [&_td:last-child]:text-right [&_td:last-child]:text-navy-text">
      {children}
    </div>
  );
}

export function Faq({ items }: { items: { q: string; a: ReactNode }[] }) {
  return (
    <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      {items.map(({ q, a }) => (
        <details key={q} className="group px-5 py-4 [&_summary::-webkit-details-marker]:hidden">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium text-navy-900">
            {q}
            <span aria-hidden className="text-slate-500 transition group-open:rotate-45">+</span>
          </summary>
          <div className="mt-3 text-sm leading-relaxed text-slate-600">{a}</div>
        </details>
      ))}
    </div>
  );
}
