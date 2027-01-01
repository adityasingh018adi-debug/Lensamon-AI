import Link from "next/link";
import { Logo } from "@/components/Logo";

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 px-4 text-center">
      <Logo size={32} />
      <div><h1 className="text-xl font-semibold text-strong">Page not found</h1><p className="mt-1 text-sm text-ink-300">The page you&apos;re looking for doesn&apos;t exist.</p></div>
      <Link href="/" className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600">Go home</Link>
    </div>
  );
}
