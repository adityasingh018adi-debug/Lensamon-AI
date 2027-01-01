"use client";
import { cx } from "@/components/ui";

export const DAYS = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [7, "Sun"]] as const;
export const ALL_DAYS = DAYS.map(([n]) => n as number);
export const daysText = (d: number[]) => (d.length === 7 ? "Every day" : DAYS.filter(([n]) => d.includes(n)).map(([, l]) => l).join(", "));

export function DayPicker({ value, onChange }: { value: number[]; onChange: (d: number[]) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
      {DAYS.map(([n, label]) => {
        const on = value.includes(n);
        return (
          <button key={n} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== n) : [...value, n].sort())}
            className={cx("h-9 rounded-lg border px-2.5 text-xs font-medium", on ? "border-accent-500 bg-accent-500/15 text-strong" : "border-ink-600 text-ink-300 hover:text-strong")}>{label}</button>
        );
      })}
    </div>
  );
}

/** "9:00, 13:30" → ["09:00", "13:30"]; null when a part is not a time. */
export function parseTimes(s: string): string[] | null {
  const parts = s.split(/[,\s]+/).filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    const m = /^(\d{1,2})[:.](\d{2})$/.exec(p);
    if (!m || +m[1]! > 23 || +m[2]! > 59) return null;
    out.push(`${m[1]!.padStart(2, "0")}:${m[2]}`);
  }
  return [...new Set(out)].sort();
}

export const limitText = (min: number | null, max: number | null) =>
  min !== null && max !== null ? `${min} to ${max} °C` : max !== null ? `${max} °C or below` : `${min} °C or above`;

/** Shrinks a phone photo to a JPEG small enough to send, as base64. */
export async function photoToJpeg(file: File): Promise<string> {
  const img = await createImageBitmap(file).catch(() => { throw new Error("This file is not a photo we can read. Take a JPEG or PNG photo."); });
  for (const [max, q] of [[1600, 0.8], [1280, 0.7], [960, 0.6]] as const) {
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const b64 = c.toDataURL("image/jpeg", q).split(",")[1]!;
    if (b64.length < 1_900_000) return b64;
  }
  throw new Error("The photo is too large.");
}
