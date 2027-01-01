"use client";
/** Two-factor sign-in (TOTP) setup and management, and personal data download. */
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Copy, Download, KeyRound, ShieldCheck, ShieldAlert } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { dateTime } from "@/lib/format";
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Modal, Spinner } from "./ui";

type Status = { enabled: boolean; enabledAt: string | null; setupPending: boolean; required: boolean; recoveryCodesLeft: number };

/** QR code drawn in the browser from the otpauth:// link: the secret never goes to a third party. */
function Qr({ value }: { value: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(value, { margin: 1, width: 200, errorCorrectionLevel: "M" }).then((u) => { if (live) setSrc(u); });
    return () => { live = false; };
  }, [value]);
  return src
    ? <img src={src} alt="QR code for your authenticator app" width={200} height={200} className="rounded-lg bg-white p-2" />
    : <div className="flex size-[200px] items-center justify-center rounded-lg bg-ink-800"><Spinner /></div>;
}

export function RecoveryCodes({ codes, email }: { codes: string[]; email: string }) {
  const [copied, setCopied] = useState(false);
  const text = `Lensmon AI recovery codes for ${email}\nEach code works once. Keep them somewhere safe.\n\n${codes.join("\n")}\n`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "lensmon-recovery-codes.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="space-y-3">
      <Alert tone="warning">Save these recovery codes now. They are shown only once. Each one signs you in once if you lose your phone.</Alert>
      <ul className="grid grid-cols-2 gap-2 rounded-lg bg-ink-850 p-4 font-mono text-sm text-ink-100" data-testid="recovery-codes">
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={async () => { await navigator.clipboard?.writeText(text).catch(() => {}); setCopied(true); }}>
          <Copy className="size-4" aria-hidden /> {copied ? "Copied" : "Copy"}
        </Button>
        <Button type="button" variant="secondary" onClick={download}><Download className="size-4" aria-hidden /> Download</Button>
      </div>
    </div>
  );
}

/** Password → QR code and key → first code → recovery codes. */
export function TwoFactorSetup({ email, onDone }: { email: string; onDone: () => void }) {
  const [step, setStep] = useState<"password" | "scan" | "codes">("password");
  const [secret, setSecret] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run<T>(fn: () => Promise<T>) {
    setBusy(true);
    setError(null);
    try { return await fn(); } catch (e) { setError(errorMessage(e)); return undefined; } finally { setBusy(false); }
  }

  if (step === "codes") {
    return (
      <div className="space-y-4">
        <Alert tone="good">Two-factor sign-in is on.</Alert>
        <RecoveryCodes codes={codes} email={email} />
        <Button onClick={onDone}>I have saved my recovery codes</Button>
      </div>
    );
  }
  if (step === "scan" && secret) {
    return (
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        const code = String(new FormData(e.currentTarget).get("code") ?? "");
        const r = await run(() => api<{ recoveryCodes: string[] }>("/auth/2fa/enable", { method: "POST", body: { code } }));
        if (r) { setCodes(r.recoveryCodes); setStep("codes"); }
      }}>
        {error && <Alert tone="critical">{error}</Alert>}
        <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-200">
          <li>Open an authenticator app on your phone (for example Google Authenticator, Microsoft Authenticator or 1Password).</li>
          <li>Scan this QR code, or type the key.</li>
          <li>Enter the 6-digit code the app shows.</li>
        </ol>
        <div className="flex flex-col items-start gap-4 sm:flex-row">
          <Qr value={secret.otpauthUri} />
          <div className="min-w-0 text-sm">
            <div className="text-ink-300">Key</div>
            <code className="mt-1 block break-words rounded bg-ink-850 px-2 py-1.5 font-mono text-ink-100" data-testid="totp-secret">{secret.secret.match(/.{1,4}/g)!.join(" ")}</code>
            <div className="mt-2 text-xs text-ink-400">Time-based, 6 digits, every 30 seconds.</div>
          </div>
        </div>
        <Field label="Code from the app"><Input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus /></Field>
        <Button disabled={busy}>{busy ? "Checking…" : "Turn on two-factor sign-in"}</Button>
      </form>
    );
  }
  return (
    <form className="space-y-4" onSubmit={async (e) => {
      e.preventDefault();
      const password = String(new FormData(e.currentTarget).get("password") ?? "");
      const r = await run(() => api<{ secret: string; otpauthUri: string }>("/auth/2fa/setup", { method: "POST", body: { password } }));
      if (r) { setSecret(r); setStep("scan"); }
    }}>
      {error && <Alert tone="critical">{error}</Alert>}
      <Field label="Your password" hint="To confirm it is you."><Input name="password" type="password" autoComplete="current-password" required /></Field>
      <Button disabled={busy}>{busy ? "Checking…" : "Continue"}</Button>
    </form>
  );
}

/** Asks for password and a code (from the app, or a recovery code). */
function PasswordAndCode({ submitLabel, danger, onSubmit }: { submitLabel: string; danger?: boolean; onSubmit: (b: { password: string; code: string }) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form className="space-y-4" onSubmit={async (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      setBusy(true);
      setError(null);
      try { await onSubmit({ password: String(f.get("password")), code: String(f.get("code")) }); }
      catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
    }}>
      {error && <Alert tone="critical">{error}</Alert>}
      <Field label="Your password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
      <Field label="Code from your app, or a recovery code"><Input name="code" autoComplete="one-time-code" required maxLength={20} /></Field>
      <Button variant={danger ? "danger" : "primary"} disabled={busy}>{busy ? "Checking…" : submitLabel}</Button>
    </form>
  );
}

export function TwoFactorCard({ email }: { email: string }) {
  const { data, error, reload } = useApi<Status>("/auth/2fa");
  const [modal, setModal] = useState<"setup" | "disable" | "codes" | null>(null);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const close = () => { setModal(null); setNewCodes(null); void reload(); };
  return (
    <Card>
      <CardHeader title="Two-factor sign-in"
        description="A code from an authenticator app on your phone, as well as your password."
        action={data ? (data.enabled ? <Badge tone="good" dot>On</Badge> : <Badge tone={data.required ? "critical" : "warning"} dot>Off</Badge>) : null} />
      <div className="space-y-3 p-5 text-sm">
        {error && <Alert tone="critical">{error}</Alert>}
        {!data && !error && <Spinner />}
        {data && data.enabled && (
          <>
            <p className="flex items-center gap-2 text-ink-200"><ShieldCheck className="size-4 text-good" aria-hidden /> On since {dateTime(data.enabledAt)}.</p>
            <p className={data.recoveryCodesLeft <= 3 ? "text-warning" : "text-ink-300"}>{data.recoveryCodesLeft} of 10 recovery codes left.</p>
            {data.required && <p className="text-xs text-ink-400">Required for your account, so it cannot be turned off.</p>}
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setModal("codes")}><KeyRound className="size-4" aria-hidden /> New recovery codes</Button>
              {!data.required && <Button variant="ghost" onClick={() => setModal("disable")}>Turn off</Button>}
            </div>
          </>
        )}
        {data && !data.enabled && (
          <>
            <p className="flex items-center gap-2 text-ink-200"><ShieldAlert className="size-4 text-warning" aria-hidden />
              {data.required ? "Required for your account. Turn it on to keep using Lensmon AI." : "Recommended: it stops someone who learns your password from signing in."}</p>
            <Button onClick={() => setModal("setup")}>Turn on</Button>
          </>
        )}
      </div>
      <Modal open={modal === "setup"} title="Turn on two-factor sign-in" onClose={close}>
        {modal === "setup" && <TwoFactorSetup email={email} onDone={close} />}
      </Modal>
      <Modal open={modal === "disable"} title="Turn off two-factor sign-in" onClose={close}>
        <PasswordAndCode submitLabel="Turn off" danger onSubmit={async (b) => { await api("/auth/2fa/disable", { method: "POST", body: b }); close(); }} />
      </Modal>
      <Modal open={modal === "codes"} title="New recovery codes" onClose={close}>
        {newCodes
          ? <div className="space-y-4"><RecoveryCodes codes={newCodes} email={email} /><Button onClick={close}>Done</Button></div>
          : <>
              <p className="mb-4 text-sm text-ink-300">Your old recovery codes will stop working.</p>
              <PasswordAndCode submitLabel="Create new codes" onSubmit={async (b) => {
                setNewCodes((await api<{ recoveryCodes: string[] }>("/auth/2fa/recovery-codes", { method: "POST", body: b })).recoveryCodes);
              }} />
            </>}
      </Modal>
    </Card>
  );
}

export function MyDataCard() {
  return (
    <Card>
      <CardHeader title="Your data" description="Download what Lensmon AI holds about you: your account, sign-in sessions, notifications and the actions you took." />
      <div className="p-5">
        <a href="/api/auth/my-data" className="inline-flex items-center gap-2 rounded-lg bg-ink-750 px-3.5 py-2 text-sm font-medium text-ink-100 ring-1 ring-inset ring-ink-600 hover:bg-ink-700" download>
          <Download className="size-4" aria-hidden /> Download my data (ZIP)
        </a>
      </div>
    </Card>
  );
}

/** Shown instead of the app when policy requires 2FA and this account has not set it up. */
export function MfaSetupGate({ email, isSuperAdmin, onDone, onLogout }: { email: string; isSuperAdmin: boolean; onDone: () => void; onLogout: () => void }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-lg p-7">
        <h1 className="flex items-center gap-2 text-lg font-semibold text-strong"><ShieldCheck className="size-5 text-accent-400" aria-hidden /> Set up two-factor sign-in</h1>
        <p className="mt-1 mb-6 text-sm text-ink-300">
          {isSuperAdmin ? "Lensmon AI requires two-factor sign-in for platform administrators." : "Your company requires two-factor sign-in for every user."} It takes about a minute.
        </p>
        <TwoFactorSetup email={email} onDone={onDone} />
        <button onClick={onLogout} className="mt-6 text-xs text-ink-400 underline hover:text-ink-200">Sign out</button>
      </Card>
    </div>
  );
}
