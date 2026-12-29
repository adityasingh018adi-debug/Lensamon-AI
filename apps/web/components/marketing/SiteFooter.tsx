import Link from "next/link";
import { Logo } from "../Logo";

export function SiteFooter() {
  const col = (title: string, items: [string, string][]) => (
    <div>
      <div className="text-xs font-semibold uppercase tracking-wider text-white">{title}</div>
      <ul className="mt-4 space-y-2.5 text-sm">
        {items.map(([href, label]) => <li key={href}><Link href={href} className="text-slate-300 hover:text-white">{label}</Link></li>)}
      </ul>
    </div>
  );
  return (
    <footer className="bg-navy-950 text-slate-300">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-2 lg:grid-cols-5 lg:px-8">
        <div className="lg:col-span-2">
          <span className="text-white"><Logo size={34} tagline taglineClass="text-brand-100" /></span>
          <p className="mt-5 max-w-sm text-sm leading-relaxed">
            AI camera monitoring for Indian businesses. Connect the CCTV you already have, get alerts your team can verify, and see every branch in one place.
          </p>
          <Link href="/contact" className="mt-5 inline-block text-sm font-medium text-white hover:underline">Talk to us →</Link>
        </div>
        {col("Product", [["/features", "Features"], ["/solutions", "Solutions"], ["/ai-monitoring", "AI monitoring"], ["/camera-compatibility", "Camera compatibility"], ["/pricing", "Pricing"]])}
        {col("Company", [["/about", "About us"], ["/contact", "Contact"], ["/register", "Start free trial"], ["/login", "Sign in"]])}
        {col("Legal", [["/privacy", "Privacy policy"], ["/terms", "Terms & conditions"]])}
      </div>
      <div className="border-t border-white/10 py-6 text-center text-xs text-slate-400">© {new Date().getFullYear()} Lensmon AI. All rights reserved. Prices exclude GST.</div>
    </footer>
  );
}
