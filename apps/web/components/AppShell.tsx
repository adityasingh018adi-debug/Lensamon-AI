"use client";
import { roleName } from "@/lib/roles";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, CircleHelp, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Search, Settings, X, type LucideIcon } from "lucide-react";
import { Logo, LogoMark } from "./Logo";
import { ThemeSwitch } from "./ThemeSwitch";
import { CommandSearch } from "./CommandSearch";
import { OtpPrompt } from "./OtpPrompt";
import { cx } from "./ui";
import { useSession } from "@/lib/session";

export type NavItem = {
  href: string; label: string; icon: LucideIcon; show?: boolean;
  /** Name in the phone bar at the bottom; only items with one are shown there. */ tab?: string;
  /** Pages that belong together: one menu entry, with a row of tabs above the page. */ subs?: { href: string; label: string; show?: boolean }[];
  /** Starts a new block in the menu. */ gap?: boolean;
};

const initials = (name: string) => name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();

/** Sidebar layout shared by the Super Admin console and the client app. */
export function AppShell({ nav, children, areaLabel, headerExtra, helpHref, settingsHref }: {
  nav: NavItem[]; children: ReactNode; areaLabel: string; headerExtra?: ReactNode; helpHref?: string; settingsHref?: string;
}) {
  const { me, logout } = useSession();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [slim, setSlim] = useState(false);
  const [search, setSearch] = useState(false);
  const [account, setAccount] = useState(false);
  const accountBox = useRef<HTMLDivElement>(null);
  // An entry opens the first of its pages this person may see; with none of them it is not shown.
  const items = nav.map((n) => { const subs = n.subs?.filter((s) => s.show !== false); return { ...n, subs, href: subs?.[0]?.href ?? n.href, show: n.show !== false && subs?.length !== 0 }; }).filter((n) => n.show);
  const pages = items.flatMap((n) => n.subs?.map((s) => ({ ...s, icon: n.icon })) ?? [{ href: n.href, label: n.label, icon: n.icon }]);
  // The most specific page wins, so /app/cameras/edge does not light up something shorter.
  const here = pages.filter((n) => pathname === n.href || (n.href !== "/app" && n.href !== "/admin" && pathname.startsWith(`${n.href}/`))).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const current = items.find((n) => n.subs ? n.subs.some((s) => s.href === here) : n.href === here), active = current?.href;
  // Tabs only on the pages themselves, not on one client or one camera inside them.
  const tabs = current?.subs && current.subs.length > 1 && pathname === here ? current.subs : null;

  useEffect(() => { setSlim(localStorage.getItem("lm.sidebar") === "slim"); }, []);
  useEffect(() => { setOpen(false); setAccount(false); }, [pathname]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearch(true); }
      if (e.key === "Escape") { setOpen(false); setAccount(false); }
    };
    const click = (e: MouseEvent) => { if (!accountBox.current?.contains(e.target as Node)) setAccount(false); };
    document.addEventListener("keydown", key); document.addEventListener("mousedown", click);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("mousedown", click); };
  }, []);
  const toggle = () => { const s = !slim; setSlim(s); localStorage.setItem("lm.sidebar", s ? "slim" : "wide"); };

  const sidebar = (small: boolean) => (
    <nav className="flex h-full flex-col" aria-label="Main">
      <div className={cx("flex h-16 shrink-0 items-center", small ? "justify-center" : "px-5")}>
        <Link href={items[0]?.href ?? "/"} aria-label="Lensmon AI, overview">{small ? <LogoMark size={28} /> : <Logo size={25} />}</Link>
      </div>
      {me.tenant && !small && (
        <div className="mx-3 mb-2 lm-well rounded-lg border border-ink-700 bg-ink-900 px-3 py-2">
          <div className="text-[11px] text-ink-400">{areaLabel}</div>
          <div className="truncate text-sm font-medium text-ink-100">{me.tenant.name}</div>
        </div>
      )}
      <ul className={cx("flex-1 space-y-0.5 overflow-y-auto pb-3", small ? "px-2" : "px-3")}>
        {items.map((n) => {
          const Icon = n.icon, on = n.href === active;
          return (
            <li key={n.href}>
              {n.gap && <div className="mx-2 my-2 border-t border-ink-700" />}
              <Link href={n.href} aria-current={on ? "page" : undefined} title={small ? n.label : undefined} aria-label={small ? n.label : undefined} onClick={() => setOpen(false)}
                className={cx("group relative flex items-center rounded-lg text-sm transition-colors", small ? "h-10 justify-center" : "gap-3 px-3 py-2",
                  on ? "lm-nav-on font-medium text-strong" : "text-ink-200 hover:bg-ink-800 hover:text-strong")}>
                {on && <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-accent-400" aria-hidden />}
                <Icon className={cx("size-[18px] shrink-0 transition-colors", on ? "text-accent-400" : "text-ink-400 group-hover:text-ink-200")} aria-hidden /> {!small && <span className="truncate">{n.label}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
      <div className={cx("border-t border-ink-700", small ? "p-2" : "p-3")}>
        <div className={cx("flex items-center gap-3", small ? "flex-col" : "px-1")}>
          <div className="flex size-9 shrink-0 items-center justify-center lm-tile text-xs font-semibold" title={me.user.fullName}>{initials(me.user.fullName)}</div>
          {!small && <div className="min-w-0 flex-1">
            <div className="truncate text-sm text-ink-100">{me.user.fullName}</div>
            <div className="truncate text-xs text-ink-400">{me.user.email}</div>
          </div>}
          <button onClick={logout} className="rounded-md p-2 text-ink-300 hover:bg-ink-750 hover:text-strong" aria-label="Sign out" title="Sign out"><LogOut className="size-4" /></button>
        </div>
      </div>
    </nav>
  );

  return (
    <div className="lm-floor min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-accent-600 focus:px-3 focus:py-2 focus:text-sm focus:text-white">Skip to content</a>
      <aside className={cx("fixed inset-y-0 left-0 z-30 hidden border-r border-ink-700 lm-rail transition-[width] duration-200 lg:block", slim ? "w-[72px]" : "w-64")}>{sidebar(slim)}</aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="lm-page absolute inset-0 bg-navy-950/70 backdrop-blur-sm" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 border-r border-ink-700 lm-rail">
            <button className="absolute right-2 top-3 z-10 p-2.5 text-ink-300" onClick={() => setOpen(false)} aria-label="Close menu"><X className="size-5" /></button>
            {sidebar(false)}
          </aside>
        </div>
      )}
      <div className={cx("transition-[padding] duration-200", slim ? "lg:pl-[72px]" : "lg:pl-64")}>
        <header className="lm-glass sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-ink-700 px-3 sm:px-6">
          <Link href={items[0]?.href ?? "/"} className="shrink-0 lg:hidden" aria-label="Lensmon AI, overview"><LogoMark size={28} /></Link>
          <button className="hidden rounded-md p-2 text-ink-300 hover:bg-ink-800 hover:text-strong lg:block" onClick={toggle} aria-label={slim ? "Expand sidebar" : "Collapse sidebar"} title={slim ? "Expand sidebar" : "Collapse sidebar"}>
            {slim ? <PanelLeftOpen className="size-5" /> : <PanelLeftClose className="size-5" />}
          </button>
          <button onClick={() => setSearch(true)} className="flex lm-well h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-ink-700 bg-ink-850 px-3 text-left text-sm text-ink-400 transition-colors hover:border-ink-600 hover:text-ink-200 sm:max-w-md">
            <Search className="size-4 shrink-0" aria-hidden /><span className="flex-1 truncate">Search</span><kbd className="hidden rounded border border-ink-600 px-1.5 text-[11px] sm:block">Ctrl K</kbd>
          </button>
          <div className="ml-auto flex items-center gap-1">
            {me.demoMode && (
              <span className="mr-1 whitespace-nowrap rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-xs font-medium text-warning" title="Demo mode: data on this server is sample data, not a production environment.">Demo<span className="hidden sm:inline"> mode</span></span>
            )}
            {headerExtra}
            <ThemeSwitch className="hidden rounded-md p-2 text-ink-200 hover:bg-ink-800 hover:text-strong sm:block" />
            {helpHref && <Link href={helpHref} className="hidden rounded-md p-2 text-ink-200 hover:bg-ink-800 hover:text-strong sm:block" aria-label="Help" title="Help"><CircleHelp className="size-5" /></Link>}
            <div className="relative" ref={accountBox}>
              <button onClick={() => setAccount(!account)} aria-expanded={account} aria-label="Account menu" className="flex items-center gap-1 rounded-lg p-1 hover:bg-ink-800">
                <span className="flex size-8 items-center justify-center lm-tile text-xs font-semibold">{initials(me.user.fullName)}</span>
                <ChevronDown className="hidden size-4 text-ink-400 sm:block" aria-hidden />
              </button>
              {account && (
                <div className="lm-pop lm-card absolute right-0 top-11 z-40 w-64 rounded-xl border border-ink-600">
                  <div className="border-b border-ink-700 px-4 py-3"><div className="truncate text-sm font-medium text-strong">{me.user.fullName}</div><div className="truncate text-xs text-ink-400">{me.user.email}</div>
                    <div className="mt-1 text-xs text-accent-300">{roleName({ role: me.user.role, is_owner: me.user.isOwner, position: me.user.position })}</div>
                    <div className="mt-1 truncate text-xs text-ink-300">{me.tenant?.name ?? "Lensmon AI Platform"}</div></div>
                  <div className="p-1.5">
                    {settingsHref && <Link href={settingsHref} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-ink-200 hover:bg-ink-750 hover:text-strong"><Settings className="size-4" aria-hidden /> Settings and password</Link>}
                    <ThemeSwitch label className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-ink-200 hover:bg-ink-750 hover:text-strong" />
                    <button onClick={logout} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-ink-200 hover:bg-ink-750 hover:text-strong"><LogOut className="size-4" aria-hidden /> Sign out</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>
        {tabs && (
          <nav aria-label={`${current!.label} pages`} className="border-b border-ink-700 print:hidden">
            <div className="lm-tabs mx-auto flex max-w-[1440px] gap-1 overflow-x-auto px-2 sm:px-4 lg:px-6">
              {tabs.map((t) => <Link key={t.href} href={t.href} ref={t.href === here ? (el) => { if (el?.parentElement) el.parentElement.scrollLeft = el.offsetLeft - 40; } : undefined} aria-current={t.href === here ? "page" : undefined}
                className={cx("relative shrink-0 whitespace-nowrap px-3 py-3 text-sm transition-colors after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full", t.href === here ? "font-medium text-strong after:bg-accent-400" : "text-ink-300 after:bg-transparent hover:text-strong")}>{t.label}</Link>)}
            </div>
          </nav>
        )}
        <main id="main" key={pathname} className="lm-page mx-auto max-w-[1440px] px-4 pb-24 pt-4 sm:px-6 lg:px-8 lg:pb-6">{children}</main>
      </div>
      <nav aria-label="Quick" className="lm-glass fixed inset-x-0 bottom-0 z-30 flex border-t border-ink-700 pb-[env(safe-area-inset-bottom)] print:hidden lg:hidden">
        {items.filter((n) => n.tab).map((n) => { const Icon = n.icon, on = n.href === active; return (
          <Link key={n.href} href={n.href} aria-current={on ? "page" : undefined} className={cx("relative flex h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium", on ? "text-strong" : "text-ink-300")}>
            {on && <span className="absolute inset-x-5 top-0 h-0.5 rounded-full bg-accent-400" aria-hidden />}<Icon className={cx("size-5", on && "text-accent-400")} aria-hidden />{n.tab}</Link>); })}
        <button onClick={() => setOpen(true)} aria-expanded={open} className="flex h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium text-ink-300"><Menu className="size-5" aria-hidden />Menu</button>
      </nav>
      <OtpPrompt />
      {search && <CommandSearch pages={pages} cameras={!!me.tenant} onClose={() => setSearch(false)} />}
    </div>
  );
}
