import Link from "next/link";
import { Logo } from "@/components/Logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center px-4 py-12">
      <div className="absolute inset-0 bg-[radial-gradient(50%_50%_at_50%_0%,rgba(47,125,255,0.14),transparent)]" aria-hidden />
      <Link href="/" className="relative mb-8"><Logo size={36} tagline /></Link>
      <div className="relative w-full max-w-md">{children}</div>
      <p className="relative mt-8 text-xs text-ink-400">
        <Link href="/privacy" className="hover:text-ink-200">Privacy</Link> · <Link href="/terms" className="hover:text-ink-200">Terms</Link>
      </p>
    </div>
  );
}
