import nodemailer, { type Transporter } from "nodemailer";
import type { FastifyBaseLogger } from "fastify";

export type Mail = { to: string; subject: string; text: string };
export type SentMail = Mail & { at: Date };

export interface Mailer {
  /** True when mail actually leaves the system (SMTP configured). */
  readonly delivers: boolean;
  send(mail: Mail): Promise<void>;
  /** Connects and authenticates to the provider without sending (health checks). */
  check?(): Promise<void>;
}

/**
 * Development mailer: writes mail to the log and keeps the last 50 in memory (tests read them).
 * Production must configure a real provider; config validation refuses "console" in production.
 */
export class ConsoleMailer implements Mailer {
  readonly delivers = false;
  readonly outbox: SentMail[] = [];
  constructor(private log?: FastifyBaseLogger) {}
  async send(mail: Mail) {
    this.outbox.push({ ...mail, at: new Date() });
    if (this.outbox.length > 50) this.outbox.shift();
    this.log?.info({ to: mail.to, subject: mail.subject }, `[dev mail] ${mail.subject}\n${mail.text}`);
  }
}

/**
 * Placeholder for the transactional email provider (SES / Postmark / Resend via SMTP).
 * Not yet implemented: needs provider credentials. See docs/operations/configuration.md.
 */
export class UnconfiguredMailer implements Mailer {
  readonly delivers = false;
  constructor(private log?: FastifyBaseLogger) {}
  async send(mail: Mail) {
    this.log?.warn({ to: mail.to, subject: mail.subject }, "Email provider not configured; message not sent");
  }
}

export class SmtpMailer implements Mailer {
  readonly delivers = true;
  private transport: Transporter;
  constructor(smtpUrl: string, private from: string) {
    this.transport = nodemailer.createTransport(smtpUrl);
  }
  async send(mail: Mail) {
    await this.transport.sendMail({ from: this.from, to: mail.to, subject: mail.subject, text: mail.text });
  }
  async check() {
    await this.transport.verify();
  }
}

/** Builds the mailer configured by EMAIL_PROVIDER (shared by the API and the worker). */
export function createMailer(config: { EMAIL_PROVIDER: string; SMTP_URL?: string; EMAIL_FROM: string }, log?: FastifyBaseLogger): Mailer {
  if (config.EMAIL_PROVIDER === "smtp" && config.SMTP_URL) return new SmtpMailer(config.SMTP_URL, config.EMAIL_FROM);
  if (config.EMAIL_PROVIDER === "console") return new ConsoleMailer(log);
  return new UnconfiguredMailer(log);
}
