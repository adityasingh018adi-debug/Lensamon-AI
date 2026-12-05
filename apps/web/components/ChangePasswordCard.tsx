"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button, Card, CardHeader, Field, Input } from "./ui";

export function ChangePasswordCard() {
  const [msg, setMsg] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Card>
      <CardHeader title="Change your password" description="Your other sessions will be signed out." />
      <form className="space-y-4 p-5" onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        if (f.get("newPassword") !== f.get("confirm")) { setMsg({ tone: "critical", text: "The new passwords do not match." }); return; }
        setBusy(true);
        try {
          await api("/auth/change-password", { method: "POST", body: { currentPassword: f.get("currentPassword"), newPassword: f.get("newPassword") } });
          setMsg({ tone: "good", text: "Password changed." });
          form.reset();
        } catch (err) { setMsg({ tone: "critical", text: errorMessage(err) }); } finally { setBusy(false); }
      }}>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Field label="Current password"><Input name="currentPassword" type="password" autoComplete="current-password" required /></Field>
        <Field label="New password" hint="At least 10 characters, using three of: lowercase, uppercase, numbers, symbols."><Input name="newPassword" type="password" autoComplete="new-password" required minLength={10} /></Field>
        <Field label="Confirm new password"><Input name="confirm" type="password" autoComplete="new-password" required /></Field>
        <Button disabled={busy}>{busy ? "Saving…" : "Change password"}</Button>
      </form>
    </Card>
  );
}
