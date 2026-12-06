"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { LogOut, Menu, X, type LucideIcon } from "lucide-react";
import { Logo } from "./Logo";
import { cx } from "./ui";
import { useSession } from "@/lib/session";

export type NavItem = { href: string; label: string; icon: LucideIcon; soon?: string; show?: boolean };

/** Sidebar layout shared by the Super Admin console and the client app. */
export function AppShell({ nav, children, areaLabel, headerExtra }: { nav: NavItem[]; children: ReactNode; areaLabel: string; headerExtra?: ReactNode }) {
  const { me, logout } = useSession();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const items = nav.filter((n) => n.show !== false);
  const isActive = (href: string) => pathname === href || (href !== "/app" && href !== "/admin" && pathname.startsWith(href));

  const sidebar = (
    <nav className="flex h-full flex-col">
      <div className="flex h-16 items-center px-5"><Link href={items[0]?.href ?? "/"}><Logo size={30} /></Link></div>
      <div className="px-5 pb-2 text-[10.5px] font-medium uppercase tracking-[0.16em] text-ink-400">{areaLabel}</div>
      <ul className="flex-1 space-y-0.5 overflow-y-auto px-3">
        {items.map((n) => {
          const Icon = n.icon;
          if (n.soon) {
            return (
              <li key={n.href}>
                <span className="flex cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2 text-sm text-ink-400" title={`Planned for ${n.soon}. Not available yet.`}>
                  <Icon className="size-4" aria-hidden /> <span className="flex-1">{n.label}</span>
                  <span className="rounded bg-ink-750 px-1.5 py-0.5 text-[10px] text-ink-300">{n.soon}</span>
                </span>
              </li>
            );
          }
          return (
            <li key={n.href}>
              <Link href={n.href} onClick={() => setOpen(false)}
                className={cx("flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
                  isActive(n.href) ? "bg-accent-500/12 text-white ring-1 ring-inset ring-accent-500/25" : "text-ink-200 hover:bg-ink-800 hover:text-white")}>
                <Icon className={cx("size-4", isActive(n.href) ? "text-accent-400" : "text-ink-400")} aria-hidden /> {n.label}
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="border-t border-ink-700 p-3">
        <div className="flex items-center gap-3 rounded-lg px-2 py-2">
          <div className="flex size-8 items-center justify-center rounded-full bg-ink-700 text-xs font-semibold text-ink-100">
            {me.user.fullName.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm text-ink-100">{me.user.fullName}</div>
            <div className="truncate text-xs text-ink-400">{me.user.email}</div>
          </div>
          <button onClick={logout} className="rounded-md p-1.5 text-ink-300 hover:bg-ink-750 hover:text-white" aria-label="Sign out" title="Sign out">
            <LogOut className="size-4" />
          </button>
        </div>
      </div>
    </nav>
  );

  return (
    <div className="min-h-screen bg-ink-950">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-ink-700 bg-ink-900 lg:block">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-ink-950/80" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 border-r border-ink-700 bg-ink-900">
            <button className="absolute right-3 top-4 p-2 text-ink-300" onClick={() => setOpen(false)} aria-label="Close menu"><X className="size-5" /></button>
            {sidebar}
          </aside>
        </div>
      )}
      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-ink-700 bg-ink-950/85 px-4 backdrop-blur sm:px-6">
          <button className="rounded-md p-2 text-ink-200 lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu"><Menu className="size-5" /></button>
          <div className="min-w-0 flex-1 truncate text-sm text-ink-300">
            {me.tenant ? <span className="font-medium text-ink-100">{me.tenant.name}</span> : <span className="font-medium text-ink-100">Lensmon AI Platform</span>}
          </div>
          {me.demoMode && (
            <span className="rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-warning" title="Demo mode: data on this server is sample data, not a production environment.">
              Demo mode
            </span>
          )}
          {headerExtra}
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
