/** TOTP (RFC 6238) for browser tests, plus a login helper that answers the two-factor step. */
const { createHmac } = require("node:crypto");

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(s) {
  let bits = 0, value = 0; const out = [];
  for (const ch of s.toUpperCase().replace(/[\s=]/g, "")) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totp(secret, time = Date.now()) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(time / 30000)));
  const mac = createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const o = mac[mac.length - 1] & 15;
  return String((((mac[o] & 127) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]) % 1e6).padStart(6, "0");
}
const msToNextStep = () => 30000 - (Date.now() % 30000) + 300;

/**
 * Enters a code on the two-factor step. A code is accepted once per 30 s step for an account, so
 * when the same account signed in moments ago, wait for the next step and try again.
 */
async function enterCode(page, secret, landing) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.fill("input[name=code]", totp(secret));
    await page.getByRole("button", { name: "Sign in" }).click();
    const r = await Promise.race([
      page.waitForURL(landing, { timeout: 8000 }).then(() => "ok"),
      page.getByRole("alert").filter({ hasText: /\S/ }).waitFor({ timeout: 8000 }).then(() => "rejected"),
    ]).catch(() => "timeout");
    if (r === "ok") return;
    await page.waitForTimeout(msToNextStep());
  }
  throw new Error("two-factor code was not accepted");
}

/** Email + password, then the code if the account has two-factor sign-in on. */
async function login(page, base, email, password, landing, secret) {
  await page.goto(`${base}/login`);
  await page.fill("input[name=email]", email); await page.fill("input[name=password]", password);
  await page.getByRole("button", { name: "Sign in" }).click();
  const target = landing instanceof RegExp ? landing : `${base}${landing}`;
  const r = await Promise.race([
    page.waitForURL(target, { timeout: 15000 }).then(() => "in"),
    page.getByRole("heading", { name: "Two-factor sign-in" }).waitFor({ timeout: 15000 }).then(() => "mfa"),
  ]);
  if (r === "mfa") {
    if (!secret) throw new Error(`${email} has two-factor sign-in on; set its secret for the test`);
    await enterCode(page, secret, target);
  }
}

/** Answers the "Confirm it is you" box that sensitive Super Admin actions open. */
async function confirmAction(page, secret) {
  const box = page.getByRole("dialog", { name: "Confirm it is you" });
  await box.waitFor();
  for (let attempt = 0; attempt < 3; attempt++) {
    await box.locator("input[name=code]").fill(totp(secret));
    await box.getByRole("button", { name: "Confirm", exact: true }).click();
    const r = await Promise.race([box.waitFor({ state: "hidden", timeout: 5000 }).then(() => page.waitForTimeout(1200)).then(() => box.isVisible()).then((v) => (v ? "rejected" : "ok")),
      box.getByRole("alert").waitFor({ timeout: 5000 }).then(() => "rejected")]).catch(() => "timeout");
    if (r === "ok") return;
    await page.waitForTimeout(msToNextStep());
  }
  throw new Error("the confirmation code was not accepted");
}

module.exports = { totp, login, confirmAction, enterCode, msToNextStep };
