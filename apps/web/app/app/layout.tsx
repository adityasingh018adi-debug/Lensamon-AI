"use client";
import { useEffect } from "react";
import { keepAlertsOn } from "@/lib/push";
import { Bell, BrainCircuit, Building2, Camera, ChartColumn, ChefHat, ClipboardCheck, CreditCard, HeartPulse, LayoutDashboard, LifeBuoy, MonitorPlay, Plug, ScrollText, Settings, Sunrise, Wrench, ShieldCheck, Users } from "lucide-react";
import { AppShell, type NavItem } from "@/components/AppShell";
import { NotificationBell } from "@/components/ai";
import { SessionProvider, useSession } from "@/lib/session";

function Shell({ children }: { children: React.ReactNode }) {
  const { can, me } = useSession();
  useEffect(() => { void keepAlertsOn(me.user.id); }, [me.user.id]);
  const nav: NavItem[] = [
    { href: "/app", label: "Overview", tab: "Home", icon: LayoutDashboard },
    { href: "/app/live", label: "Live monitoring", tab: "Live", icon: MonitorPlay, group: "Monitor" },
    { href: "/app/cameras", label: "Cameras", icon: Camera, group: "Monitor" },
    { href: "/app/health", label: "Camera health", icon: HeartPulse, group: "Monitor" },
    { href: "/app/alerts", label: "Violations and alerts", tab: "Alerts", icon: Bell, group: "Monitor", show: can("alerts.view") },
    { href: "/app/ai", label: "AI detection", icon: BrainCircuit, group: "Monitor", show: can("cameras.manage") },
    { href: "/app/hygiene", label: "Food safety", icon: ChefHat, group: "Compliance", show: can("reports.view") },
    { href: "/app/summary", label: "Daily summary", icon: Sunrise, group: "Compliance", show: can("reports.view") },
    { href: "/app/tasks", label: "Fix-it tasks", tab: "Tasks", icon: Wrench, group: "Compliance", show: can("reports.view") },
    { href: "/app/compliance", label: "Hygiene compliance", icon: ClipboardCheck, group: "Compliance", show: can("reports.view") },
    { href: "/app/reports", label: "Analytics and reports", icon: ChartColumn, group: "Compliance", show: can("reports.view") },
    { href: "/app/branches", label: "Locations", icon: Building2, group: "Organisation" },
    { href: "/app/users", label: "Team and access", icon: Users, group: "Organisation", show: can("users.manage") },
    { href: "/app/subscription", label: "Subscription and billing", icon: CreditCard, group: "Organisation", show: can("billing.manage") },
    { href: "/app/integrations", label: "Integrations", icon: Plug, group: "Organisation", show: can("cameras.manage") },
    { href: "/app/audit", label: "Activity log", icon: ScrollText, group: "Organisation", show: can("audit.view") },
    { href: "/app/privacy", label: "Privacy and data", icon: ShieldCheck, group: "Organisation", show: can("company.manage") },
    { href: "/app/settings", label: "Settings", icon: Settings, group: "Organisation" },
    { href: "/app/support", label: "Help and support", icon: LifeBuoy, group: "Organisation", show: can("support.manage") },
  ];
  return <AppShell nav={nav} areaLabel="Organisation" headerExtra={<NotificationBell />} settingsHref="/app/settings" helpHref={can("support.manage") ? "/app/support" : undefined}>{children}</AppShell>;
}

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  return <SessionProvider area="app"><Shell>{children}</Shell></SessionProvider>;
}
