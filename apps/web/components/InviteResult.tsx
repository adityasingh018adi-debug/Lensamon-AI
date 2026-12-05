"use client";
import { useState } from "react";
import { Copy } from "lucide-react";
import { Alert, Button, Input } from "./ui";

/** Shows whether an invitation was emailed, or the one-time link when email delivery is not configured. */
export function InviteResult({ invitation }: { invitation: { emailed: boolean; link: string | null } }) {
  const [copied, setCopied] = useState(false);
  if (invitation.emailed) return <Alert tone="good">The invitation has been emailed to the administrator.</Alert>;
  return (
    <div className="space-y-2">
      <Alert tone="warning">Email delivery is not configured, so nothing was emailed. Send this one-time link to the administrator securely. It expires in 7 days and won&apos;t be shown again.</Alert>
      <div className="flex gap-2">
        <Input readOnly value={invitation.link ?? ""} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" aria-label="Invitation link" />
        <Button type="button" variant="secondary" onClick={() => { void navigator.clipboard.writeText(invitation.link ?? ""); setCopied(true); }}>
          <Copy className="size-4" /> {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

