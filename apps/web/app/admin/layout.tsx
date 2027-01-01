"use client";
import { Building2, LayoutDashboard, LifeBuoy, Receipt, Settings, ShieldCheck } from "lucide-react";
import { AppShell, type NavItem } from "@/components/AppShell";
import { SessionProvider } from "@/lib/session";

const nav: NavItem[] = [
  { href: "/admin", label: "Overview", tab: "Home", icon: LayoutDashboard },
  { href: "/admin/clients", label: "Clients", tab: "Clients", icon: Building2, subs: [{ href: "/admin/clients", label: "Clients" }, { href: "/admin/requests", label: "Demo requests" }] },
  { href: "/admin/payments", label: "Billing", tab: "Billing", icon: Receipt, subs: [
    { href: "/admin/payments", label: "Payments" }, { href: "/admin/plans", label: "Plans & pricing" }, { href: "/admin/billing", label: "Invoices & set-up" }, { href: "/admin/reports", label: "Reports" }] },
  { href: "/admin/support", label: "Support", tab: "Support", icon: LifeBuoy },
  { href: "/admin/security", label: "Security", icon: ShieldCheck, gap: true, subs: [{ href: "/admin/security", label: "Security" }, { href: "/admin/audit", label: "Audit log" }, { href: "/admin/privacy", label: "Data retention" }] },
  { href: "/admin/settings", label: "Settings", icon: Settings, subs: [{ href: "/admin/settings", label: "Settings" }, { href: "/admin/ai-modules", label: "AI modules" }, { href: "/admin/system", label: "System status" }] },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider area="admin">
      <AppShell nav={nav} areaLabel="Super Admin">{children}</AppShell>
    </SessionProvider>
  );
}
