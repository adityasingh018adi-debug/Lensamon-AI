"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Menu, X } from "lucide-react";
import { Logo } from "../Logo";
import { ThemeSwitch } from "../ThemeSwitch";

const links = [
  { href: "/", label: "Home" },
  { href: "/solutions", label: "Solutions" },
  { href: "/ai-monitoring", label: "AI monitoring" },
  { href: "/features", label: "Platform" },
  { href: "/pricing", label: "Pricing" },
  { href: "/about", label: "About" },
  { href: "/contact", label: "Contact" },
];

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const isActive = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));
  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-panel/95 text-strong backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-8 px-4 sm:px-6 lg:px-8">
        <Link href="/" aria-label="Lensmon AI home"><Logo size={27} /></Link>
        <nav aria-label="Main" className="hidden flex-1 items-center justify-center gap-7 text-sm font-medium lg:flex">
          {links.map((l) => (
            <Link key={l.href} href={l.href} aria-current={isActive(l.href) ? "page" : undefined}
              className={isActive(l.href) ? "text-link" : "text-slate-600 hover:text-link"}>{l.label}</Link>
          ))}
        </nav>
        <div className="ml-auto hidden items-center gap-2 lg:ml-0 lg:flex">
          <ThemeSwitch className="rounded-md p-2 text-slate-600 hover:text-link" />
          <Link href="/login" className="px-3 py-2 text-sm font-medium text-slate-700 hover:text-link">Sign in</Link>
          <Link href="/contact" className="lm-btn rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm shadow-brand-600/30 hover:bg-brand-700">Request a demo</Link>
        </div>
        <ThemeSwitch className="ml-auto p-2.5 text-slate-700 lg:hidden" />
        <button className="-ml-6 p-2.5 text-slate-700 lg:hidden" onClick={() => setOpen(!open)} aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open}>
          {open ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </div>
      {open && (
        <nav aria-label="Main" className="lm-menu border-t border-slate-200 bg-panel px-4 py-3 lg:hidden">
          {[...links, { href: "/login", label: "Sign in" }].map((l) => (
            <Link key={l.href} href={l.href} onClick={() => setOpen(false)} className="block py-2.5 text-base font-medium text-slate-700">{l.label}</Link>
          ))}
          <Link href="/contact" onClick={() => setOpen(false)} className="mt-2 block rounded-lg bg-brand-600 px-4 py-2.5 text-center text-sm font-semibold text-white">Request a demo</Link>
        </nav>
      )}
    </header>
  );
}
