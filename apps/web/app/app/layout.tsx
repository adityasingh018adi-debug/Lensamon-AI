"use client";
import { Bell, Brain, Building2, Camera, ChartColumn, ChefHat, CreditCard, HeartPulse, LayoutDashboard, LifeBuoy, MonitorPlay, ScrollText, Settings, ShieldCheck, Users } from "lucide-react";
import { AppShell, type NavItem } from "@/components/AppShell";
import { NotificationBell } from "@/components/ai";
import { SessionProvider, useSession } from "@/lib/session";

function Shell({ children }: { children: React.ReactNode }) {
  const { can } = useSession();
  const nav: NavItem[] = [
    { href: "/app", label: "Dashboard", icon: LayoutDashboard },
    { href: "/app/live", label: "Live monitoring", icon: MonitorPlay },
    { href: "/app/cameras", label: "Cameras", icon: Camera },
    { href: "/app/health", label: "Camera health", icon: HeartPulse },
    { href: "/app/alerts", label: "AI alerts", icon: Bell, show: can("alerts.view") },
    { href: "/app/ai", label: "AI set-up", icon: Brain, show: can("cameras.manage") },
    { href: "/app/hygiene", label: "Kitchen hygiene", icon: ChefHat, show: can("reports.view") },
    { href: "/app/reports", label: "Reports", icon: ChartColumn, show: can("reports.view") },
    { href: "/app/branches", label: "Branches", icon: Building2 },
    { href: "/app/users", label: "Users & access", icon: Users, show: can("users.manage") },
    { href: "/app/subscription", label: "Subscription & billing", icon: CreditCard, show: can("billing.manage") },
    { href: "/app/support", label: "Support", icon: LifeBuoy, show: can("support.manage") },
    { href: "/app/audit", label: "Activity log", icon: ScrollText, show: can("audit.view") },
    { href: "/app/privacy", label: "Privacy & data", icon: ShieldCheck, show: can("company.manage") },
    { href: "/app/settings", label: "Settings", icon: Settings },
  ];
  return <AppShell nav={nav} areaLabel="Company" headerExtra={<NotificationBell />}>{children}</AppShell>;
}

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  return <SessionProvider area="app"><Shell>{children}</Shell></SessionProvider>;
}
