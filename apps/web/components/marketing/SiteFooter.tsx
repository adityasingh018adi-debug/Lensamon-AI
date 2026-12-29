import Link from "next/link";
import { Mail, MapPin, Phone } from "lucide-react";
import { Logo } from "../Logo";
import { CONTACT } from "./contact";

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
          <ul className="mt-5 space-y-2 text-sm">
            {CONTACT.phone && <li><a href={`tel:${CONTACT.phone.replace(/\s/g, "")}`} className="inline-flex items-center gap-2 hover:text-white"><Phone className="size-4 text-brand-100" aria-hidden />{CONTACT.phone}</a></li>}
            {CONTACT.email && <li><a href={`mailto:${CONTACT.email}`} className="inline-flex items-center gap-2 hover:text-white"><Mail className="size-4 text-brand-100" aria-hidden />{CONTACT.email}</a></li>}
            {CONTACT.address && <li className="flex gap-2"><MapPin className="mt-0.5 size-4 shrink-0 text-brand-100" aria-hidden /><span>{CONTACT.address.map((l) => <span key={l} className="block">{l}</span>)}</span></li>}
            <li><Link href="/contact" className="font-medium text-white hover:underline">Book a demo →</Link></li>
          </ul>
        </div>
        {col("Product", [["/features", "Features"], ["/solutions", "Solutions"], ["/ai-monitoring", "AI monitoring"], ["/camera-compatibility", "Camera compatibility"], ["/pricing", "Pricing"]])}
        {col("Company", [["/about", "About us"], ["/contact", "Contact"], ["/register", "Start free trial"], ["/login", "Sign in"]])}
        {col("Legal", [["/privacy", "Privacy policy"], ["/terms", "Terms & conditions"]])}
      </div>
      <div className="border-t border-white/10 py-6 text-center text-xs text-slate-400">© {new Date().getFullYear()} Lensmon AI. All rights reserved. Prices exclude GST.</div>
    </footer>
  );
}
