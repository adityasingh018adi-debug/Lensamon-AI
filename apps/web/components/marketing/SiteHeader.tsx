"use client";
import Link from "next/link";
import { useState } from "react";
import { Menu, X } from "lucide-react";
import { Logo } from "../Logo";

const links = [
  { href: "/solutions", label: "Solutions" },
  { href: "/features", label: "Features" },
  { href: "/ai-monitoring", label: "AI Monitoring" },
  { href: "/camera-compatibility", label: "Cameras" },
  { href: "/pricing", label: "Pricing" },
  { href: "/about", label: "About" },
  { href: "/contact", label: "Contact" },
];

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  return (
    <header className="sticky top-0 z-40 border-b border-white/5 bg-ink-950/80 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-8 px-4 sm:px-6 lg:px-8">
        <Link href="/" aria-label="Lensmon AI home"><Logo size={30} /></Link>
        <nav className="hidden flex-1 items-center gap-6 text-sm text-ink-200 lg:flex">
          {links.map((l) => <Link key={l.href} href={l.href} className="hover:text-white">{l.label}</Link>)}
        </nav>
        <div className="ml-auto hidden items-center gap-2 lg:flex">
          <Link href="/login" className="px-3 py-2 text-sm text-ink-200 hover:text-white">Sign in</Link>
          <Link href="/contact" className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600">Request a demo</Link>
        </div>
        <button className="ml-auto p-2 text-ink-200 lg:hidden" onClick={() => setOpen(!open)} aria-label="Menu">{open ? <X className="size-5" /> : <Menu className="size-5" />}</button>
      </div>
      {open && (
        <nav className="border-t border-white/5 px-4 py-3 lg:hidden">
          {[...links, { href: "/login", label: "Sign in" }, { href: "/contact", label: "Request a demo" }].map((l) => (
            <Link key={l.href} href={l.href} onClick={() => setOpen(false)} className="block py-2 text-sm text-ink-100">{l.label}</Link>
          ))}
        </nav>
      )}
    </header>
  );
}
