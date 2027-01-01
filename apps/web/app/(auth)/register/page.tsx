"use client";
import Link from "next/link";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { Card } from "@/components/ui";
import { DemoRequestForm } from "@/components/marketing/DemoRequestForm";

function Register() {
  const plan = useSearchParams().get("plan");
  return (
    <Card className="p-7">
      <h1 className="text-lg font-semibold text-strong">Start your Lensmon AI trial</h1>
      <p className="mt-1 text-sm text-ink-300">
        Tell us about your business. We verify every new company account, then email your administrator an invitation
        to set a password. This usually takes less than one business day.
      </p>
      <div className="mt-6 -mx-6 -mb-6 [&>form]:border-0 [&>form]:bg-transparent">
        <DemoRequestForm intent={`Trial request${plan ? ` (plan: ${plan})` : ""}`} />
      </div>
      <p className="mt-8 text-center text-xs text-ink-400">Already have an account? <Link href="/login" className="text-accent-300">Sign in</Link></p>
    </Card>
  );
}
export default function RegisterPage() {
  return <Suspense><Register /></Suspense>;
}
