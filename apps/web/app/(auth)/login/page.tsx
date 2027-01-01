"use client";
import Link from "next/link";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError, errorMessage, setCsrfToken } from "@/lib/api";
import { homeFor, type Me } from "@/lib/session";
import { Alert, Button, Card, Field, Input } from "@/components/ui";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [useRecovery, setUseRecovery] = useState(false);

  type Session = { user: { role: Me["user"]["role"] }; csrfToken: string };
  function signedIn(r: Session) {
    setCsrfToken(r.csrfToken);
    const next = params.get("next");
    // Only same-site relative paths are accepted as redirect targets.
    const safe = next && next.startsWith("/") && !next.startsWith("//") ? next : null;
    const home = homeFor(r.user.role);
    router.replace(safe && safe.startsWith(home) ? safe : home);
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const r = await api<Session | { mfaRequired: true; challenge: string }>("/auth/login", {
        method: "POST", body: { email: f.get("email"), password: f.get("password") },
      });
      if ("mfaRequired" in r) { setChallenge(r.challenge); setBusy(false); return; }
      signedIn(r);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  async function submitCode(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = String(new FormData(e.currentTarget).get("code") ?? "");
    setBusy(true);
    setError(null);
    try {
      signedIn(await api<Session>("/auth/login/2fa", {
        method: "POST", body: useRecovery ? { challenge, recoveryCode: value } : { challenge, code: value },
      }));
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_challenge_expired") setChallenge(null);
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (challenge) {
    return (
      <Card className="p-7">
        <h1 className="text-lg font-semibold text-strong">Two-factor sign-in</h1>
        <p className="mt-1 text-sm text-ink-300">{useRecovery ? "Enter one of your recovery codes." : "Enter the 6-digit code from your authenticator app."}</p>
        <form onSubmit={submitCode} className="mt-6 space-y-4" key={useRecovery ? "rc" : "totp"}>
          {error && <Alert tone="critical">{error}</Alert>}
          <Field label={useRecovery ? "Recovery code" : "Code"}>
            {useRecovery
              ? <Input name="code" autoComplete="off" placeholder="XXXX-XXXX-XXXX" maxLength={20} required autoFocus />
              : <Input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus />}
          </Field>
          <Button type="submit" className="w-full" disabled={busy}>{busy ? "Checking…" : "Sign in"}</Button>
        </form>
        <div className="mt-5 flex justify-between text-xs">
          <button className="text-accent-300 hover:text-accent-400" onClick={() => { setUseRecovery(!useRecovery); setError(null); }}>
            {useRecovery ? "Use a code from my app" : "Lost your phone? Use a recovery code"}
          </button>
          <button className="text-ink-400 hover:text-ink-200" onClick={() => { setChallenge(null); setError(null); }}>Back</button>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-7">
      <h1 className="text-lg font-semibold text-strong">Sign in</h1>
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
