const { chromium } = require("playwright");
/**
 * Browser test of Phase 7 (two-factor sign-in, company 2FA policy, privacy page, data exports,
 * Content-Security-Policy) against the LAB stack (API + worker + web).
 *
 * It first resets the owner's two-factor sign-in with the server CLI (as a Super Admin who lost
 * their phone would), so every run starts from "required but not set up". The new key is written
 * to E2E_OWNER_TOTP_FILE so the other browser tests can sign the owner in.
 *
 *   E2E_DEMO_PASSWORD=… E2E_OWNER_EMAIL=… E2E_OWNER_PASSWORD=… E2E_OWNER_TOTP_FILE=… node e2e/security.cjs
 */
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { unzipSync } = require(require.resolve("fflate", { paths: [path.join(__dirname, "..", "apps", "api")] }));
const { totp, login, enterCode, msToNextStep } = require("./lib/two-factor.cjs");

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const OUT = process.env.E2E_SCREENSHOT_DIR ?? path.join(__dirname, "..", "docs", "screenshots", "phase7");
const { E2E_DEMO_PASSWORD: DEMO_PASSWORD, E2E_OWNER_EMAIL: OWNER, E2E_OWNER_PASSWORD: OWNER_PW, E2E_OWNER_TOTP_FILE: TOTP_FILE } = process.env;
if (!DEMO_PASSWORD || !OWNER || !OWNER_PW || !TOTP_FILE) { console.error("Set E2E_DEMO_PASSWORD, E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD, E2E_OWNER_TOTP_FILE"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const pages = new Set();
const step = async (name, fn) => { try { await fn(); results.push(["PASS", name]); } catch (e) {
  results.push(["FAIL", name, e.message.split("\n").slice(0, 2).join(" | ")]);
  let i = 0; for (const p of pages) await p.screenshot({ path: path.join(OUT, `fail-${results.length}-${i++}.png`) }).catch(() => {}); } };
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name) });
const download = async (page, trigger) => {
  const [d] = await Promise.all([page.waitForEvent("download"), trigger()]);
  return { name: d.suggestedFilename(), body: fs.readFileSync(await d.path()) };
};
/** Reads the key shown during setup ("ABCD EFGH …"). */
const shownSecret = async (page) => (await page.getByTestId("totp-secret").innerText()).replace(/\s+/g, "");

(async () => {
  const browser = await chromium.launch();
  const cspErrors = [];
  const newPage = async (opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true, ...opts });
    const p = await ctx.newPage();
    p.on("console", (m) => { if (/Content.Security.Policy|Refused to/i.test(m.text())) cspErrors.push(m.text()); });
    pages.add(p);
    return p;
  };
  let ownerSecret = null;
  let recovery = [];

  await step("CLI resets the owner's two-factor sign-in", async () => {
    const out = execFileSync("pnpm", ["--silent", "--filter", "@lensmon/api", "reset-2fa", OWNER], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
    expect(/reset for/.test(out), out);
  });

  const owner = await newPage();
  await step("owner without 2FA can only set it up, then enrols with the QR code", async () => {
    await login(owner, BASE, OWNER, OWNER_PW, "/admin");
    await owner.getByRole("heading", { name: "Set up two-factor sign-in" }).waitFor();
    // The API refuses everything else while setup is pending.
    const blocked = await owner.evaluate(async () => (await fetch("/api/platform/overview")).status);
    expect(blocked === 403, `platform API answered ${blocked}`);
    await shot(owner, "01-setup-required.png");
    await owner.fill("input[name=password]", OWNER_PW); await owner.getByRole("button", { name: "Continue" }).click();
    await owner.getByAltText("QR code for your authenticator app").waitFor();
    ownerSecret = await shownSecret(owner);
    expect(/^[A-Z2-7]{32}$/.test(ownerSecret), `secret ${ownerSecret}`);
    await shot(owner, "02-setup-qr.png");
    await owner.fill("input[name=code]", totp(ownerSecret)); await owner.getByRole("button", { name: "Turn on two-factor sign-in" }).click();
    await owner.getByTestId("recovery-codes").waitFor();
    recovery = (await owner.getByTestId("recovery-codes").innerText()).split(/\s+/).filter((x) => /^[A-Z2-9]{4}-/.test(x));
    expect(recovery.length === 10, `got ${recovery.length} recovery codes`);
    await shot(owner, "03-recovery-codes.png");
    await owner.getByRole("button", { name: "I have saved my recovery codes" }).click();
    await owner.getByText("Platform overview").waitFor();
    fs.writeFileSync(TOTP_FILE, ownerSecret + "\n", { mode: 0o600 });
  });

  await step("sign-in asks for the code; a wrong code is refused", async () => {
    const p = await newPage();
    await p.goto(`${BASE}/login`); await p.fill("input[name=email]", OWNER); await p.fill("input[name=password]", OWNER_PW);
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.getByRole("heading", { name: "Two-factor sign-in" }).waitFor();
    await p.fill("input[name=code]", totp(ownerSecret, Date.now() - 5 * 60_000)); await p.getByRole("button", { name: "Sign in" }).click();
    await p.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
    expect(/not correct/.test(await p.getByRole("alert").filter({ hasText: /\S/ }).innerText()), "no wrong-code message");
    await shot(p, "04-login-code-step.png");
    await p.waitForTimeout(msToNextStep()); // the enrol code used this step
    await enterCode(p, ownerSecret, `${BASE}/admin`);
    await p.getByText("Platform overview").waitFor();
    await p.context().close(); pages.delete(p);
  });

  await step("a recovery code signs in once", async () => {
    const p = await newPage();
    await p.goto(`${BASE}/login`); await p.fill("input[name=email]", OWNER); await p.fill("input[name=password]", OWNER_PW);
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.getByRole("button", { name: "Lost your phone? Use a recovery code" }).click();
    await p.fill("input[name=code]", recovery[0].toLowerCase()); await p.getByRole("button", { name: "Sign in" }).click();
    await p.waitForURL(`${BASE}/admin`);
    await p.goto(`${BASE}/admin/settings`);
    await p.getByText("9 of 10 recovery codes left.").waitFor();
    await p.context().close(); pages.delete(p);
  });

  await step("platform settings and data retention pages", async () => {
    await owner.goto(`${BASE}/admin/settings`);
    await owner.getByText("security.require_2fa_super_admin").waitFor();
    await owner.getByRole("heading", { name: "Two-factor sign-in" }).scrollIntoViewIfNeeded();
    await shot(owner, "05-admin-settings.png");
    await owner.goto(`${BASE}/admin/privacy`);
    await owner.getByRole("heading", { name: "Data retention" }).waitFor();
    await shot(owner, "06-admin-retention.png");
  });

  const admin = await newPage();
  let adminSecret = null;
  await step("client admin turns on 2FA from Settings", async () => {
    await login(admin, BASE, "admin@sunrise.demo", DEMO_PASSWORD, "/app");
    await admin.goto(`${BASE}/app/settings`);
    await admin.getByRole("button", { name: "Turn on", exact: true }).click();
    await admin.fill("input[name=password]", DEMO_PASSWORD); await admin.getByRole("button", { name: "Continue" }).click();
    await admin.getByAltText("QR code for your authenticator app").waitFor();
    adminSecret = await shownSecret(admin);
    await shot(admin, "07-client-setup-modal.png");
    await admin.fill("input[name=code]", totp(adminSecret)); await admin.getByRole("button", { name: "Turn on two-factor sign-in" }).click();
    await admin.getByTestId("recovery-codes").waitFor();
    await admin.getByRole("button", { name: "I have saved my recovery codes" }).click();
    await admin.getByText(/On since/).waitFor();
    await shot(admin, "08-client-settings-2fa-on.png");
  });

  const viewer = await newPage();
  let viewerSecret = null;
  await step("company requires 2FA: the viewer must set it up before continuing", async () => {
    await login(viewer, BASE, "viewer@sunrise.demo", DEMO_PASSWORD, "/app");
    await admin.goto(`${BASE}/app/privacy`);
    await admin.getByRole("button", { name: "Require for all users" }).click();
    await admin.getByText(/Two-factor sign-in is now required/).waitFor();
    await shot(admin, "09-privacy-page.png");
    await viewer.reload();
    await viewer.getByText("Your company requires two-factor sign-in for every user.").waitFor();
    await shot(viewer, "10-viewer-setup-required.png");
    await viewer.fill("input[name=password]", DEMO_PASSWORD); await viewer.getByRole("button", { name: "Continue" }).click();
    viewerSecret = await shownSecret(viewer);
    await viewer.fill("input[name=code]", totp(viewerSecret)); await viewer.getByRole("button", { name: "Turn on two-factor sign-in" }).click();
    await viewer.getByRole("button", { name: "I have saved my recovery codes" }).click();
    await viewer.getByRole("link", { name: "Dashboard" }).first().waitFor();
  });

  await step("admin resets the viewer's 2FA (lost phone); the viewer is signed out", async () => {
    await admin.goto(`${BASE}/app/users`);
    await admin.getByRole("button", { name: /Reset two-factor for/ }).first().click();
    await shot(admin, "11-reset-2fa.png");
    await admin.getByRole("button", { name: "Reset two-factor", exact: true }).click();
    await admin.getByRole("dialog").waitFor({ state: "detached" }).catch(() => {});
    const status = await viewer.evaluate(async () => (await fetch("/api/auth/me")).status);
    expect(status === 401, `viewer session answered ${status}`);
  });

  await step("company data export and personal data download contain no secrets", async () => {
    await admin.goto(`${BASE}/app/privacy`);
    const company = await download(admin, () => admin.getByRole("link", { name: "Download company data (ZIP)" }).click());
    const files = unzipSync(new Uint8Array(company.body));
    for (const f of ["README.txt", "company.json", "users.json", "cameras.json", "alerts.json", "invoices.json", "audit_log.json"]) expect(files[f], `missing ${f}`);
    const all = Object.values(files).map((b) => Buffer.from(b).toString("utf8")).join("\n");
    expect(!/password_hash|totp_secret|token_hash|code_hash|argon2/.test(all), "export contains secrets");
    expect(all.includes("Sunrise"), "export lacks company data");
    await admin.goto(`${BASE}/app/settings`);
    const mine = await download(admin, () => admin.getByRole("link", { name: "Download my data (ZIP)" }).click());
    const mf = unzipSync(new Uint8Array(mine.body));
    expect(JSON.parse(Buffer.from(mf["account.json"]).toString())[0].email === "admin@sunrise.demo", "wrong account in personal export");
  });

  await step("deletion request needs the exact company name", async () => {
    await admin.goto(`${BASE}/app/privacy`);
    await admin.getByRole("button", { name: "Request deletion" }).click();
    await admin.fill("input[name=confirmName]", "Not the name"); await admin.getByRole("button", { name: "Send deletion request" }).click();
    await admin.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
    await shot(admin, "12-deletion-confirm.png");
    await admin.getByRole("button", { name: "Cancel" }).click();
  });

  await step("cleanup: policy back to optional, admin turns 2FA off", async () => {
    await admin.goto(`${BASE}/app/privacy`);
    await admin.getByRole("button", { name: "Make optional" }).click();
    await admin.getByText(/now optional/).waitFor();
    await admin.goto(`${BASE}/app/settings`);
    await admin.getByRole("button", { name: "Turn off" }).click();
    await admin.waitForTimeout(msToNextStep()); // the enrol code used the current step
    await admin.fill("input[name=password]", DEMO_PASSWORD); await admin.fill("input[name=code]", totp(adminSecret));
    await admin.getByRole("dialog").getByRole("button", { name: "Turn off" }).click();
    await admin.getByRole("button", { name: "Turn on", exact: true }).waitFor();
  });

  await step("CSP: every page carries a nonce policy and scripts run under it", async () => {
    const p = await newPage();
    const res = await p.goto(`${BASE}/login`);
    const csp = res.headers()["content-security-policy"] ?? "";
    expect(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/.test(csp), `CSP: ${csp}`);
    expect(/frame-ancestors 'none'/.test(csp) && /object-src 'none'/.test(csp), "missing frame-ancestors/object-src");
    const res2 = await p.goto(`${BASE}/login`);
    expect(res2.headers()["content-security-policy"] !== csp, "nonce is not fresh per request");
    const nonced = await p.evaluate(() => [...document.scripts].filter((s) => s.nonce).length);
    expect(nonced > 0, "no nonced scripts");
    // Interactivity proves the nonced scripts ran: the sign-in form validates client-side.
    await p.fill("input[name=email]", "nobody@example.com"); await p.fill("input[name=password]", "x");
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
    expect(cspErrors.length === 0, `CSP violations: ${cspErrors.slice(0, 3).join(" | ")}`);
  });

  await step("phone: two-factor step", async () => {
    const p = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await p.goto(`${BASE}/login`); await p.fill("input[name=email]", OWNER); await p.fill("input[name=password]", OWNER_PW);
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.getByRole("heading", { name: "Two-factor sign-in" }).waitFor();
    await shot(p, "13-phone-code-step.png");
  });

  await browser.close();
  for (const r of results) console.log(r.join("  "));
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
