"use client";
import { useEffect, useRef, useState } from "react";
import { setCodeAsker } from "@/lib/api";
import { Alert, Button, Field, Input, Modal } from "./ui";

/** Asks for a fresh authenticator code when the server wants one for a sensitive action, then the action continues. Mounted once per page shell. */
export function OtpPrompt() {
  const [ask, setAsk] = useState<{ message: string; wrong: boolean } | null>(null);
  const answer = useRef<((code: string | null) => void) | null>(null);
  useEffect(() => {
    setCodeAsker((message, wrong) => new Promise((resolve) => { answer.current?.(null); answer.current = resolve; setAsk({ message, wrong }); }));
    return () => { answer.current?.(null); setCodeAsker(null); };
  }, []);
  const done = (code: string | null) => { setAsk(null); answer.current?.(code); answer.current = null; };
  return (
    <div className="relative z-[60]">
      <Modal open={!!ask} title="Confirm it is you" onClose={() => done(null)} width="max-w-sm">
        {ask && (
          <form className="space-y-4 text-left" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); done(String(new FormData(e.currentTarget).get("code")).replace(/\s/g, "")); }}>
            {ask.wrong ? <Alert tone="critical">{ask.message}</Alert> : <p className="text-sm text-ink-200">{ask.message}</p>}
            <Field label="Code from your phone" hint="6 digits. Each code works once, so wait for a new one if you have just used it.">
              <Input key={String(ask.wrong)} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus className="text-center font-mono text-lg tracking-[.4em]" />
            </Field>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => done(null)}>Cancel</Button><Button>Confirm</Button></div>
          </form>
        )}
      </Modal>
    </div>
  );
}
