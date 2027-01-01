"use client";
import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { BAR, THEME_COOKIE, themeOf, type Theme } from "@/lib/theme";

const EVENT = "lm-theme";

/** Light or Dark, kept for a year on this device. With `label` it is a full menu row, without it an icon button. */
export function ThemeSwitch({ label, className }: { label?: boolean; className?: string }) {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => {
    const read = () => setTheme(themeOf(document.documentElement.dataset.theme));
    read();
    window.addEventListener(EVENT, read);
    return () => window.removeEventListener(EVENT, read);
  }, []);
  const next: Theme = theme === "light" ? "dark" : "light", text = `${next === "light" ? "Light" : "Dark"} theme`, Icon = next === "light" ? Sun : Moon;
  const change = () => {
    document.documentElement.dataset.theme = next;
    document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", BAR[next]);
    window.dispatchEvent(new Event(EVENT));
  };
  return <button type="button" onClick={change} title={label ? undefined : text} aria-label={label ? undefined : text} className={className}><Icon className={label ? "size-4" : "size-5"} aria-hidden />{label && text}</button>;
}
