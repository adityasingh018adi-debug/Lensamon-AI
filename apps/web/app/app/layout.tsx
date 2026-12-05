"use client";
import { Bell, Building2, Camera, ChartColumn, CreditCard, HeartPulse, LayoutDashboard, LifeBuoy, MonitorPlay, ScrollText, Settings, Users } from "lucide-react";
import { AppShell, type NavItem } from "@/components/AppShell";
import { SessionProvider, useSession } from "@/lib/session";

function Shell({ children }: { children: React.ReactNode }) {
  const { can } = useSession();
  const nav: NavItem[] = [
    { href: "/app", label: "Dashboard", icon: LayoutDashboard },
    { href: "/app/cameras", label: "Cameras", icon: Camera, soon: "Phase 3" },
    { href: "/app/live", label: "Live monitoring", icon: MonitorPlay, soon: "Phase 3" },
    { href: "/app/health", label: "Camera health", icon: HeartPulse, soon: "Phase 3" },
    { href: "/app/alerts", label: "AI alerts", icon: Bell, soon: "Phase 4" },
    { href: "/app/reports", label: "Reports", icon: ChartColumn, soon: "Phase 6" },
    { href: "/app/branches", label: "Branches", icon: Building2 },
    { href: "/app/users", label: "Users & access", icon: Users, show: can("users.manage") },
    { href: "/app/subscription", label: "Subscription & billing", icon: CreditCard, show: can("billing.manage") },
    { href: "/app/support", label: "Support", icon: LifeBuoy, soon: "Phase 6", show: can("support.manage") },
    { href: "/app/audit", label: "Activity log", icon: ScrollText, show: can("audit.view") },
    { href: "/app/settings", label: "Settings", icon: Settings },
  ];
  return <AppShell nav={nav} areaLabel="Company">{children}</AppShell>;
}

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  return <SessionProvider area="app"><Shell>{children}</Shell></SessionProvider>;
}
