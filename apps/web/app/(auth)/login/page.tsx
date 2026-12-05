"use client";
import Link from "next/link";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, errorMessage, setCsrfToken } from "@/lib/api";
import { homeFor, type Me } from "@/lib/session";
import { Alert, Button, Card, Field, Input } from "@/components/ui";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ user: { role: Me["user"]["role"] }; csrfToken: string }>("/auth/login", {
        method: "POST", body: { email: f.get("email"), password: f.get("password") },
      });
      setCsrfToken(r.csrfToken);
      const next = params.get("next");
      // Only same-site relative paths are accepted as redirect targets.
      const safe = next && next.startsWith("/") && !next.startsWith("//") ? next : null;
      const home = homeFor(r.user.role);
      router.replace(safe && safe.startsWith(home) ? safe : home);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Card className="p-7">
      <h1 className="text-lg font-semibold text-white">Sign in</h1>
      <p className="mt-1 text-sm text-ink-300">Welcome back to Lensmon AI.</p>
      <form onSubmit={submit} className="mt-6 space-y-4">
        {error && <Alert tone="critical">{error}</Alert>}
        <Field label="Email"><Input name="email" type="email" autoComplete="username" required autoFocus /></Field>
        <Field label="Password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
        <div className="flex justify-end"><Link href="/forgot-password" className="text-xs text-accent-300 hover:text-accent-400">Forgot password?</Link></div>
        <Button type="submit" className="w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
      </form>
      <p className="mt-6 text-center text-xs text-ink-400">New to Lensmon AI? <Link href="/register" className="text-accent-300 hover:text-accent-400">Start a trial</Link></p>
    </Card>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
