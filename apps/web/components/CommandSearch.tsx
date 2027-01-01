"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Building2, Camera, Search, type LucideIcon } from "lucide-react";
import { useApi } from "@/lib/useApi";
import type { NavItem } from "./AppShell";
import { cx } from "./ui";

type Hit = { href: string; label: string; sub: string; icon: LucideIcon };

/** Finds pages, and the cameras and locations this user may see (the server decides which). */
export function CommandSearch({ pages, cameras, onClose }: { pages: Pick<NavItem, "href" | "label" | "icon">[]; cameras: boolean; onClose: () => void }) {
  const router = useRouter();
  const cams = useApi<{ cameras: { id: string; name: string; branch_name: string }[] }>(cameras ? "/tenant/cameras" : null);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const all: Hit[] = [
    ...pages.map((p) => ({ href: p.href, label: p.label, sub: "Page", icon: p.icon })),
    ...(cams.data?.cameras ?? []).map((c) => ({ href: `/app/cameras/${c.id}`, label: c.name, sub: `Camera · ${c.branch_name}`, icon: Camera })),
    ...[...new Set((cams.data?.cameras ?? []).map((c) => c.branch_name))].map((b) => ({ href: "/app/branches", label: b, sub: "Location", icon: Building2 })),
  ];
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = all.filter((h) => words.every((w) => `${h.label} ${h.sub}`.toLowerCase().includes(w))).slice(0, 30);
  const go = (h?: Hit) => { if (h) { onClose(); router.push(h.href); } };
  useEffect(() => { setAt(0); }, [q]);
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
  return (
    <div className="lm-page fixed inset-0 z-50 flex items-start justify-center bg-navy-950/70 p-3 pt-[10vh] backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Search" className="lm-pop w-full max-w-xl overflow-hidden rounded-xl border border-ink-600 bg-ink-850 shadow-2xl shadow-black/60"
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(hits.length - 1, i + 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
          if (e.key === "Enter") { e.preventDefault(); go(hits[at]); }
        }}>
        <div className="flex items-center gap-3 border-b border-ink-700 px-4">
          <Search className="size-4 shrink-0 text-ink-400" aria-hidden />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={cameras ? "Search pages, cameras and locations" : "Search pages"} aria-label="Search"
            className="h-12 w-full bg-transparent text-sm text-ink-100 placeholder:text-ink-400 !outline-none" />
          <button onClick={onClose} className="rounded border border-ink-600 px-1.5 text-[11px] text-ink-300">Esc</button>
        </div>
        {hits.length === 0 ? <p className="px-4 py-8 text-center text-sm text-ink-300">Nothing found for &ldquo;{q}&rdquo;.</p> : (
          <ul ref={list} className="max-h-[50vh] overflow-y-auto p-2">
            {hits.map((h, i) => (
              <li key={`${h.href}${h.label}`}>
                <button onClick={() => go(h)} onMouseMove={() => setAt(i)} className={cx("flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left", i === at ? "bg-accent-500/14" : "")}>
                  <h.icon className="size-4 shrink-0 text-ink-300" aria-hidden /><span className="min-w-0 flex-1 truncate text-sm text-ink-100">{h.label}</span><span className="shrink-0 text-xs text-ink-400">{h.sub}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
