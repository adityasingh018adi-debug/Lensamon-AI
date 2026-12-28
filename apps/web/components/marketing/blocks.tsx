import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export function PageHero({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <section className="relative overflow-hidden border-b border-white/5">
      <div className="absolute inset-0 bg-[radial-gradient(60%_80%_at_50%_0%,rgba(47,125,255,0.14),transparent)]" aria-hidden />
      <div className="relative mx-auto max-w-4xl px-4 py-20 text-center sm:px-6">
        <div className="text-xs font-semibold uppercase tracking-[0.18em] text-accent-400">{eyebrow}</div>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl">{title}</h1>
        {children && <div className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-ink-200">{children}</div>}
      </div>
    </section>
  );
}

export function FeatureGrid({ items, light = false }: { items: { icon: LucideIcon; title: string; body: string }[]; light?: boolean }) {
  return (
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {items.map(({ icon: Icon, title, body }) => (
        <div key={title} className={light ? "rounded-xl border border-slate-200 bg-white p-6" : "rounded-xl border border-ink-700 bg-ink-800/60 p-6"}>
          <div className={light ? "flex size-10 items-center justify-center rounded-lg bg-accent-500/10 text-accent-600" : "flex size-10 items-center justify-center rounded-lg bg-accent-500/12 text-accent-400"}>
            <Icon className="size-5" aria-hidden />
          </div>
          <h3 className={light ? "mt-4 text-base font-semibold text-slate-900" : "mt-4 text-base font-semibold text-white"}>{title}</h3>
          <p className={light ? "mt-2 text-sm leading-relaxed text-slate-600" : "mt-2 text-sm leading-relaxed text-ink-300"}>{body}</p>
        </div>
      ))}
    </div>
  );
}

export function Prose({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-14 text-[15px] leading-relaxed text-ink-200 sm:px-6 [&_h2]:mt-10 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-white [&_li]:mt-1.5 [&_p]:mt-4 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5 [&_table]:mt-4 [&_table]:w-full [&_td]:border-b [&_td]:border-ink-700 [&_td]:py-2 [&_td]:pr-4 [&_td:last-child]:text-right [&_td:last-child]:text-ink-100">
      {children}
    </div>
  );
}

export function Faq({ items }: { items: { q: string; a: ReactNode }[] }) {
  return (
    <div className="divide-y divide-ink-700 rounded-xl border border-ink-700 bg-ink-900/60">
      {items.map(({ q, a }) => (
        <details key={q} className="group px-5 py-4 [&_summary::-webkit-details-marker]:hidden">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium text-white">
            {q}
            <span aria-hidden className="text-ink-400 transition group-open:rotate-45">+</span>
          </summary>
          <div className="mt-3 text-sm leading-relaxed text-ink-300">{a}</div>
        </details>
      ))}
    </div>
  );
}
