"use client";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { turnOffHere } from "./push";
import { api, ApiError, setCsrfToken } from "./api";
import { MfaSetupGate } from "@/components/security";

export type Me = {
  user: { id: string; email: string; fullName: string; role: "super_admin" | "client_admin" | "client_viewer"; tenantId: string | null; permissions: string[]; isOwner: boolean; position: string | null };
  tenant: { id: string; name: string; slug: string; status: string } | null;
  subscription: { status: string; plan_name: string; plan_code: string; camera_limit: number; current_period_end: string; trial_ends_at: string | null } | null;
  csrfToken: string;
  demoMode: boolean;
  security: { totpEnabled: boolean; mfaRequired: boolean; mfaSetupRequired: boolean };
};

type Ctx = { me: Me; refresh: () => Promise<void>; logout: () => Promise<void>; can: (perm: string) => boolean };
const SessionContext = createContext<Ctx | null>(null);

export const homeFor = (role: Me["user"]["role"]) => (role === "super_admin" ? "/admin" : "/app");

/**
 * Loads the session and enforces the area's audience. This is a UX guard only:
 * every API route enforces authentication, role and tenant on the server.
 */
export function SessionProvider({ area, children }: { area: "admin" | "app"; children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const router = useRouter();
  const pathname = usePathname();

  const load = useCallback(async () => {
    try {
      const m = await api<Me>("/auth/me");
      setCsrfToken(m.csrfToken);
      const wanted = area === "admin" ? m.user.role === "super_admin" : m.user.role !== "super_admin";
      if (!wanted) { router.replace(homeFor(m.user.role)); return; }
      setMe(m);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      else throw e;
    }
  }, [area, pathname, router]);

  useEffect(() => { void load(); }, [load]);

  const logout = useCallback(async () => {
    await turnOffHere();
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    setCsrfToken(null);
    router.replace("/login");
  }, [router]);

  if (!me) {
    return <div className="flex min-h-screen items-center justify-center"><div className="size-6 animate-spin rounded-full border-2 border-ink-600 border-t-accent-400" aria-label="Loading" /></div>;
  }
  if (me.security?.mfaSetupRequired) {
    return <MfaSetupGate email={me.user.email} isSuperAdmin={me.user.role === "super_admin"} onDone={() => void load()} onLogout={() => void logout()} />;
  }
  const can = (perm: string) => me.user.role === "super_admin" || me.user.permissions.includes(perm);
  return <SessionContext.Provider value={{ me, refresh: load, logout, can }}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const c = useContext(SessionContext);
  if (!c) throw new Error("useSession outside SessionProvider");
  return c;
}
