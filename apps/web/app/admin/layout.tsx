"use client";
import { Activity, Building2, DatabaseZap, ChartColumn, CreditCard, Inbox, Receipt, LayoutDashboard, LifeBuoy, ScrollText, Settings, ShieldCheck, Tags, Brain } from "lucide-react";
import { AppShell, type NavItem } from "@/components/AppShell";
import { SessionProvider } from "@/lib/session";

const nav: NavItem[] = [
  { href: "/admin", label: "Overview", tab: "Home", icon: LayoutDashboard },
  { href: "/admin/clients", label: "Clients", tab: "Clients", icon: Building2 },
  { href: "/admin/plans", label: "Plans & pricing", icon: Tags },
  { href: "/admin/billing", label: "Billing", icon: Receipt },
  { href: "/admin/payments", label: "Payments", tab: "Payments", icon: CreditCard },
  { href: "/admin/reports", label: "Reports", icon: ChartColumn },
  { href: "/admin/ai-modules", label: "AI modules", icon: Brain },
  { href: "/admin/support", label: "Support tickets", tab: "Support", icon: LifeBuoy },
  { href: "/admin/requests", label: "Demo requests", icon: Inbox },
  { href: "/admin/security", label: "Security", icon: ShieldCheck },
  { href: "/admin/audit", label: "Audit log", icon: ScrollText },
  { href: "/admin/privacy", label: "Data retention", icon: DatabaseZap },
  { href: "/admin/system", label: "System status", icon: Activity },
  { href: "/admin/settings", label: "Platform settings", icon: Settings },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider area="admin">
      <AppShell nav={nav} areaLabel="Super Admin">{children}</AppShell>
    </SessionProvider>
  );
}
