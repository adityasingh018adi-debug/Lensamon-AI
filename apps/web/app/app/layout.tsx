"use client";
import { useEffect } from "react";
import { keepAlertsOn } from "@/lib/push";
import { Bell, Camera, ChartColumn, ChefHat, LayoutDashboard, LifeBuoy, MonitorPlay, Settings, Users, Wrench } from "lucide-react";
import { AppShell, type NavItem } from "@/components/AppShell";
import { NotificationBell } from "@/components/ai";
import { SessionProvider, useSession } from "@/lib/session";

function Shell({ children }: { children: React.ReactNode }) {
  const { can, me } = useSession();
  useEffect(() => { void keepAlertsOn(me.user.id); }, [me.user.id]);
  const reports = can("reports.view"), setUp = can("cameras.manage");
  const nav: NavItem[] = [
    { href: "/app", label: "Overview", tab: "Home", icon: LayoutDashboard },
    { href: "/app/live", label: "Live monitoring", tab: "Live", icon: MonitorPlay, subs: [{ href: "/app/live", label: "Live video" }, { href: "/app/monitoring", label: "All-camera status" }] },
    { href: "/app/alerts", label: "Alerts", tab: "Alerts", icon: Bell, show: can("alerts.view") },
    { href: "/app/cameras", label: setUp ? "Cameras and AI" : "Cameras", icon: Camera, subs: [
      { href: "/app/cameras", label: "Cameras" }, { href: "/app/ai", label: "AI detection", show: setUp }, { href: "/app/health", label: "Camera health" }, { href: "/app/branches", label: "Locations" }] },
    { href: "/app/hygiene", label: "Food safety", icon: ChefHat, show: reports, gap: true, subs: [{ href: "/app/hygiene", label: "Daily checks" }, { href: "/app/compliance", label: "Hygiene score" }] },
    { href: "/app/tasks", label: "Fix-it tasks", tab: "Tasks", icon: Wrench, show: reports },
    { href: "/app/summary", label: "Reports", icon: ChartColumn, show: reports, subs: [{ href: "/app/summary", label: "Daily summary" }, { href: "/app/reports", label: "Analytics" }] },
    { href: "/app/users", label: "Team", icon: Users, show: can("users.manage"), gap: true },
    { href: "/app/settings", label: "Settings", icon: Settings, subs: [
      { href: "/app/settings", label: "Account" }, { href: "/app/subscription", label: "Plan and billing", show: can("billing.manage") }, { href: "/app/integrations", label: "Integrations", show: setUp },
      { href: "/app/privacy", label: "Privacy and data", show: can("company.manage") }, { href: "/app/audit", label: "Activity log", show: can("audit.view") }] },
    { href: "/app/support", label: "Help", icon: LifeBuoy, show: can("support.manage") },
  ];
  return <AppShell nav={nav} areaLabel="Organisation" headerExtra={<NotificationBell />} settingsHref="/app/settings" helpHref={can("support.manage") ? "/app/support" : undefined}>{children}</AppShell>;
}

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  return <SessionProvider area="app"><Shell>{children}</Shell></SessionProvider>;
}
