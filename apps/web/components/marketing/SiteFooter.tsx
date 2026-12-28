import Link from "next/link";
import { Logo } from "../Logo";

export function SiteFooter() {
  const col = (title: string, items: [string, string][]) => (
    <div>
      <div className="text-xs font-semibold uppercase tracking-wider text-ink-300">{title}</div>
      <ul className="mt-3 space-y-2 text-sm">
        {items.map(([href, label]) => <li key={href}><Link href={href} className="text-ink-300 hover:text-white">{label}</Link></li>)}
      </ul>
    </div>
  );
  return (
    <footer className="border-t border-white/5 bg-ink-950">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-4 lg:px-8">
        <div>
          <Logo size={30} tagline />
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-ink-400">AI-assisted camera monitoring for businesses across India.</p>
        </div>
        {col("Product", [["/solutions", "Solutions"], ["/features", "Features"], ["/ai-monitoring", "AI Monitoring"], ["/camera-compatibility", "Camera compatibility"], ["/pricing", "Pricing"]])}
        {col("Company", [["/about", "About us"], ["/contact", "Contact"], ["/register", "Start a trial"]])}
        {col("Legal", [["/privacy", "Privacy policy"], ["/terms", "Terms & conditions"]])}
      </div>
      <div className="border-t border-white/5 py-6 text-center text-xs text-ink-400">© {new Date().getFullYear()} Lensmon AI. All rights reserved.</div>
    </footer>
  );
}
