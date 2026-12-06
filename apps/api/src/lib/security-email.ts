import type { Mailer } from "./mailer.js";

/**
 * Account-security notices (two-factor turned on/off/reset, recovery code used). Sent directly,
 * like password-reset mail, because they also go to Super Admins, who have no tenant for the
 * notifications queue. A mail failure never blocks the security change itself.
 */
export async function sendSecurityEmail(mailer: Mailer, to: string, name: string, subject: string, body: string) {
  try {
    await mailer.send({
      to,
      subject: `Lensmon AI security: ${subject}`,
      text: `Hello ${name},\n\n${body}\n\nTime: ${new Date().toISOString().replace("T", " ").slice(0, 16)} UTC\n\nLensmon AI`,
    });
  } catch {
    /* logged by the mailer; the change has already been made and audited */
  }
}
