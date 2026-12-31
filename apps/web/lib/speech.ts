"use client";
/** Speech to text by the browser. Lensmon never receives the sound. */
import { useCallback, useEffect, useRef, useState } from "react";

type Heard = { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> };
type Recognition = { lang: string; interimResults: boolean; maxAlternatives: number; start(): void; stop(): void; abort(): void; onresult: ((e: Heard) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null };
const engine = (): (new () => Recognition) | undefined => { const w = window as unknown as Record<string, new () => Recognition>; return w.SpeechRecognition ?? w.webkitSpeechRecognition; };
const BLOCKED = "This browser does not allow voice here. Type or tap instead.";
const ERRORS: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it for this site in the browser, then tap again.", "service-not-allowed": BLOCKED,
  "no-speech": "Nothing was heard. Tap the microphone and speak again.", "audio-capture": "No microphone was found.", network: "The browser's voice service could not be reached. Type or tap instead.",
};

/** `onFinal` gets the browser's different hearings of the same words, most likely first. */
export function useSpeech({ onText, onFinal, onProblem }: { onText?: (text: string) => void; onFinal: (lines: string[]) => void; onProblem: (text: string) => void }) {
  const [available, setAvailable] = useState(false);
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognition | null>(null);
  // The voice handlers outlive a render, so they always call the newest versions.
  const latest = useRef({ onText, onFinal, onProblem }); latest.current = { onText, onFinal, onProblem };
  useEffect(() => { setAvailable(!!engine()); return () => { if (rec.current) { rec.current.onend = rec.current.onresult = rec.current.onerror = null; rec.current.abort(); } }; }, []);
  const toggle = useCallback(() => {
    if (listening) { rec.current?.stop(); return; }
    const S = engine(); if (!S) return;
    const r = new S(); rec.current = r;
    r.lang = "en-IN"; r.interimResults = true; r.maxAlternatives = 4;
    r.onresult = (e) => {
      const result = e.results[e.resultIndex]!, lines = Array.from(result, (x) => x.transcript.trim());
      latest.current.onText?.(lines[0]!);
      if (result.isFinal) latest.current.onFinal(lines);
    };
    r.onerror = (e) => { if (e.error !== "aborted") latest.current.onProblem(ERRORS[e.error] ?? "Voice did not work. Type or tap instead."); };
    r.onend = () => setListening(false);
    try { r.start(); setListening(true); } catch { latest.current.onProblem(BLOCKED); }
  }, [listening]);
  return { available, listening, toggle };
}
