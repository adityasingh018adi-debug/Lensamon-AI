import { Mic, Square } from "lucide-react";
import { cx } from "@/components/ui";

export function MicButton({ listening, disabled, onClick }: { listening: boolean; disabled?: boolean; onClick: () => void }) {
  const text = listening ? "Stop listening" : "Speak a command";
  return <button type="button" onClick={onClick} disabled={disabled} aria-pressed={listening} aria-label={text} title={text}
    className={cx("grid size-12 shrink-0 place-items-center rounded-full text-white disabled:opacity-50", listening ? "animate-pulse bg-critical motion-reduce:animate-none" : "bg-accent-600 hover:bg-accent-500")}>
    {listening ? <Square className="size-5" aria-hidden /> : <Mic className="size-5" aria-hidden />}</button>;
}
