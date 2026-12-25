"use client";
import { useState } from "react";
import { Copy } from "lucide-react";

export function CopyBlock({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div>
      <div className="flex justify-end">
        <button type="button" className="mb-1 inline-flex items-center gap-1 rounded border border-ink-600 px-2 py-1 text-[11px] text-ink-200 hover:bg-ink-750"
          onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>
          <Copy className="size-3" />{done ? "Copied" : `Copy ${label.toLowerCase().startsWith("docker") ? "command" : "all"}`}</button>
      </div>
      <pre className="overflow-x-auto rounded-lg border border-ink-700 bg-ink-950 p-3 text-xs text-ink-100" aria-label={label}>{text}</pre>
    </div>
  );
}
