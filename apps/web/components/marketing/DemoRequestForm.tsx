"use client";
import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button, Field, Input, Textarea } from "../ui";

export function DemoRequestForm({ intent }: { intent?: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setState("sending");
    setError(null);
    try {
      await api("/public/demo-requests", {
        method: "POST",
        body: {
          fullName: f.get("fullName"), company: f.get("company"), email: f.get("email"), phone: f.get("phone"),
          cameraCount: f.get("cameraCount") ? Number(f.get("cameraCount")) : undefined,
          message: [intent, f.get("message")].filter(Boolean).join("\n"),
        },
      });
      setState("sent");
    } catch (err) {
      setError(errorMessage(err));
      setState("idle");
    }
  }

  if (state === "sent") {
    return (
      <div className="rounded-xl border border-good/30 bg-good/5 p-8 text-center">
        <CheckCircle2 className="mx-auto size-8 text-good" aria-hidden />
        <h2 className="mt-3 font-semibold text-white">Thank you, we&apos;ve received your request.</h2>
        <p className="mt-1 text-sm text-ink-300">Our team will contact you shortly.</p>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border border-ink-700 bg-ink-800/60 p-6">
      {error && <Alert tone="critical">{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name"><Input name="fullName" required maxLength={120} autoComplete="name" /></Field>
        <Field label="Company"><Input name="company" required maxLength={160} autoComplete="organization" /></Field>
        <Field label="Work email"><Input name="email" type="email" required autoComplete="email" /></Field>
        <Field label="Phone (optional)"><Input name="phone" type="tel" maxLength={30} autoComplete="tel" /></Field>
      </div>
      <Field label="Approximate number of cameras"><Input name="cameraCount" type="number" min={1} max={100000} /></Field>
      <Field label="Anything we should know? (optional)"><Textarea name="message" rows={4} maxLength={2000} /></Field>
      <Button type="submit" disabled={state === "sending"} className="w-full">{state === "sending" ? "Sending…" : "Request a demo"}</Button>
      <p className="text-center text-xs text-ink-400">We use these details only to respond to your request. See our <a className="underline" href="/privacy">privacy policy</a>.</p>
    </form>
  );
}
