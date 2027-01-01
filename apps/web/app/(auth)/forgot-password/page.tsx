"use client";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button, Card, Field, Input } from "@/components/ui";

export default function ForgotPassword() {
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/forgot-password", { method: "POST", body: { email: new FormData(e.currentTarget).get("email") } });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="p-7">
      <h1 className="text-lg font-semibold text-strong">Reset your password</h1>
      {done ? (
        <p className="mt-4 text-sm text-ink-200">If an account exists for that email, we&apos;ve sent a reset link. It expires in 30 minutes.</p>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-4">
          {error && <Alert tone="critical">{error}</Alert>}
          <Field label="Email"><Input name="email" type="email" required autoFocus /></Field>
          <Button type="submit" className="w-full" disabled={busy}>{busy ? "Sending…" : "Send reset link"}</Button>
        </form>
      )}
      <p className="mt-6 text-center text-xs"><Link href="/login" className="text-accent-300">Back to sign in</Link></p>
    </Card>
  );
}
