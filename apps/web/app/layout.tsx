import { Motion3D } from "@/components/Motion3D";
import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { BAR, THEME_COOKIE, themeOf } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Lensmon AI — See. Detect. Protect.", template: "%s · Lensmon AI" },
  description: "AI camera monitoring for businesses: connect your CCTV, get intelligent alerts, and manage every site from one secure dashboard.",
  icons: { icon: "/favicon.svg", apple: "/icons/apple-180.png" },
  appleWebApp: { capable: true, title: "Lensmon", statusBarStyle: "black" },
};

const theme = async () => themeOf((await cookies()).get(THEME_COOKIE)?.value);

export async function generateViewport(): Promise<Viewport> {
  return { themeColor: BAR[await theme()] };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Pages render per request so each gets a fresh CSP nonce (see proxy.ts).
  await connection();
  return (
    <html lang="en-IN" data-theme={await theme()} suppressHydrationWarning className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="min-h-screen font-sans">{children}<Motion3D /></body>
    </html>
  );
}
