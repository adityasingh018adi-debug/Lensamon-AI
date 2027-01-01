import Link from "next/link";
import { Logo } from "@/components/Logo";
import { ThemeSwitch } from "@/components/ThemeSwitch";
import { CameraScene } from "@/components/three/CameraScene";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.25fr_1fr]">
      <div className="lm-stage relative hidden overflow-hidden border-r border-ink-700 bg-ink-900 lg:block">
        <CameraScene className="absolute inset-0" />
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-ink-900 via-ink-900/85 to-transparent px-12 pb-10 pt-24">
          <p className="max-w-lg text-2xl font-semibold leading-snug tracking-tight text-strong">AI-powered visual intelligence for safer, smarter operations.</p>
          <p className="mt-2 text-xs text-ink-300">Illustration, not a customer camera.</p>
        </div>
      </div>
      <div className="relative flex flex-col items-center justify-center px-4 py-12">
      <ThemeSwitch className="absolute right-4 top-4 rounded-md p-2.5 text-ink-200 hover:bg-ink-750 hover:text-strong" />
      <Link href="/" className="relative mb-8"><Logo size={34} tagline /></Link>
      <div className="relative w-full max-w-md">{children}</div>
      <p className="relative mt-8 text-xs text-ink-400">
        <Link href="/privacy" className="hover:text-ink-200">Privacy</Link> · <Link href="/terms" className="hover:text-ink-200">Terms</Link>
      </p>
      </div>
    </div>
  );
}
