"use client";
import Link from "next/link";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button, Card, Field, Input } from "./ui";

/** Shared by password reset and invitation acceptance. */
export function SetPasswordForm({ mode }: { mode: "reset" | "invite" }) {
  const token = useSearchParams().get("token");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (f.get("password") !== f.get("confirm")) { setError("The passwords do not match."); return; }
    setBusy(true);
    setError(null);
    try {
      await api(mode === "reset" ? "/auth/reset-password" : "/auth/accept-invite", { method: "POST", body: { token, password: f.get("password") } });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-7">
      <h1 className="text-lg font-semibold text-strong">{mode === "reset" ? "Choose a new password" : "Welcome to Lensmon AI"}</h1>
      {mode === "invite" && !done && <p className="mt-1 text-sm text-ink-300">Set a password to activate your account.</p>}
      {!token ? (
        <div className="mt-5"><Alert tone="critical">This link is incomplete. Open the link from your email again.</Alert></div>
      ) : done ? (
        <div className="mt-5 space-y-4">
          <Alert tone="good">{mode === "reset" ? "Your password has been changed." : "Your account is active."} You can now sign in.</Alert>
          <Link href="/login" className="block rounded-lg bg-accent-500 py-2 text-center text-sm font-medium text-white hover:bg-accent-600">Go to sign in</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-4">
          {error && <Alert tone="critical">{error}</Alert>}
          <Field label="New password" hint="At least 10 characters, using three of: lowercase, uppercase, numbers, symbols.">
            <Input name="password" type="password" autoComplete="new-password" required minLength={10} />
          </Field>
          <Field label="Confirm password"><Input name="confirm" type="password" autoComplete="new-password" required /></Field>
          <Button type="submit" className="w-full" disabled={busy}>{busy ? "Saving…" : mode === "reset" ? "Change password" : "Activate account"}</Button>
        </form>
      )}
    </Card>
  );
}
