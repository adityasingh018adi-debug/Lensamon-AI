const { chromium } = require("playwright");
/**
 * Browser smoke test of the real UI against a running stack (API + web + seeded demo data).
 *   E2E_BASE_URL=http://localhost:3000 E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... E2E_ADMIN_TOTP_SECRET=... E2E_DEMO_PASSWORD=... node e2e/smoke.cjs
 * Requires `pnpm seed` (DEMO_MODE) for the demo viewer/admin accounts. Writes screenshots to docs/screenshots.
 */
const path = require("node:path");
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const OUT = process.env.E2E_SCREENSHOT_DIR ?? path.join(__dirname, "..", "docs", "screenshots");
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD;
const DEMO_PASSWORD = process.env.E2E_DEMO_PASSWORD;
if (!ADMIN_EMAIL || !ADMIN_PASSWORD || !DEMO_PASSWORD) { console.error("Set E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD and E2E_DEMO_PASSWORD"); process.exit(2); }
const results = [];
const RUN = Date.now().toString(36).slice(-4);
const step = async (name, fn) => { try { await fn(); results.push(["PASS", name]); } catch (e) { results.push(["FAIL", name, e.message.split("\n")[0]]); } };

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const newPage = async (ctx) => {
    ctx.setDefaultTimeout(10000);
    const p = await ctx.newPage();
    p.on("console", (m) => m.type() === "error" && errors.push(`${p.url()} :: ${m.text()}`));
    p.on("pageerror", (e) => errors.push(`${p.url()} :: ${e.message}`));
    p.on("response", (r) => { if (r.url().includes("/api/") && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
    return p;
  };
  const shotCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const pub = await newPage(shotCtx);

  await step("home renders", async () => { await pub.goto(BASE); await pub.getByText("One intelligent view").waitFor(); await pub.screenshot({ path: `${OUT}/01-home.png` }); });
  await step("pricing shows plans from API", async () => { await pub.goto(`${BASE}/pricing`); await pub.getByText("₹2,999").waitFor(); await pub.screenshot({ path: `${OUT}/02-pricing.png`, fullPage: false });
    await pub.getByRole("tab", { name: "Yearly" }).click(); await pub.getByText("₹29,990").waitFor(); });
  await step("demo request submits", async () => { await pub.goto(`${BASE}/contact`);
    await pub.fill("input[name=fullName]", "Meera Iyer"); await pub.fill("input[name=company]", "Coastal Pharma");
    await pub.fill("input[name=email]", `meera.${RUN}@coastalpharma.test`); await pub.fill("input[name=cameraCount]", "24");
    await pub.getByRole("button", { name: "Request a demo" }).click(); await pub.getByText("received your request").waitFor(); });
  await step("protected page redirects to login", async () => { await pub.goto(`${BASE}/admin`); await pub.waitForURL(/\/login\?next=%2Fadmin/); await pub.screenshot({ path: `${OUT}/03-login.png` }); });

  // ---------------- Super Admin
  const admin = await newPage(shotCtx);
  let inviteLink = null;
  await step("super admin logs in", async () => {
    await require("./lib/two-factor.cjs").login(admin, BASE, ADMIN_EMAIL, ADMIN_PASSWORD, "/admin", process.env.E2E_ADMIN_TOTP_SECRET); await admin.getByText("Platform overview").waitFor(); await admin.getByText("Healthy").first().waitFor();
    await admin.screenshot({ path: `${OUT}/04-admin-overview.png` }); });
  await step("super admin creates a client", async () => {
    await admin.goto(`${BASE}/admin/clients`); await admin.getByRole("button", { name: "New client" }).click();
    await admin.fill("input[name=name]", `Coastal Pharma ${RUN}`); await admin.fill("input[name=gstin]", "27AABCC1234D1Z5"); await admin.fill("input[name=city]", "Mumbai");
    await admin.fill("input[name=adminName]", "Meera Iyer"); await admin.fill("input[name=adminEmail]", `meera.${RUN}@coastalpharma.test`);
    const dlg = admin.getByRole("dialog"); await dlg.locator("select").nth(0).selectOption("professional"); await dlg.locator("select").nth(1).selectOption("active");
    await admin.screenshot({ path: `${OUT}/05-admin-new-client.png` });
    await admin.getByRole("button", { name: /Create client/ }).click(); await require("./lib/two-factor.cjs").confirmAction(admin, process.env.E2E_ADMIN_TOTP_SECRET); await admin.getByText("has been created").waitFor();
    inviteLink = await admin.locator("input[aria-label='Invitation link']").inputValue();
    if (!inviteLink.includes("/accept-invite?token=")) throw new Error("no invite link");
    await admin.getByRole("link", { name: "Open client" }).click(); await admin.getByText("Subscription history").waitFor();
    await admin.screenshot({ path: `${OUT}/06-admin-client-detail.png` }); });
  await step("super admin extends subscription", async () => {
    await admin.getByRole("button", { name: /Extend/ }).click(); await admin.fill("input[name=extendDays]", "15"); await admin.fill("input[name=extraCameras]", "2");
    await admin.getByRole("button", { name: "Save", exact: true }).click(); await admin.getByText("16 + 2 extra").waitFor(); });
  await step("clients list + plans + requests pages", async () => {
    await admin.goto(`${BASE}/admin/clients`); await admin.getByText(`Coastal Pharma ${RUN}`).waitFor(); await admin.screenshot({ path: `${OUT}/07-admin-clients.png` });
    await admin.goto(`${BASE}/admin/plans`); await admin.getByText("Not offered").first().waitFor(); await admin.screenshot({ path: `${OUT}/08-admin-plans.png` });
    await admin.goto(`${BASE}/admin/requests`); await admin.getByText("Coastal Pharma").first().waitFor(); });

  // ---------------- Invited client admin
  const clientCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const client = await newPage(clientCtx);
  await step("invited admin accepts invitation", async () => {
    await client.goto(inviteLink); await client.fill("input[name=password]", "Coastal-Rx-2026!"); await client.fill("input[name=confirm]", "Coastal-Rx-2026!");
    await client.getByRole("button", { name: "Activate account" }).click(); await client.getByText("Your account is active").waitFor(); });
  await step("client admin logs in to dashboard", async () => {
    await client.goto(`${BASE}/login`); await client.fill("input[name=email]", `meera.${RUN}@coastalpharma.test`); await client.fill("input[name=password]", "Coastal-Rx-2026!");
    await client.getByRole("button", { name: "Sign in" }).click(); await client.waitForURL(`${BASE}/app`); await client.getByText("Welcome, Meera").waitFor(); });
  await step("client admin adds branches", async () => {
    await client.goto(`${BASE}/app/branches`);
    for (const [n, c] of [["Andheri Plant", "Mumbai"], ["Thane Warehouse", "Thane"]]) {
      await client.getByRole("button", { name: /Add/ }).first().click(); await client.fill("input[name=name]", n); await client.fill("input[name=city]", c);
      await client.getByRole("button", { name: "Save branch" }).click(); await client.getByRole("cell", { name: n, exact: true }).waitFor();
    }
    await client.screenshot({ path: `${OUT}/09-client-branches.png` }); });
  await step("client admin invites a viewer with an extra permission", async () => {
    await client.goto(`${BASE}/app/users`); await client.getByRole("button", { name: "Invite user" }).click();
    await client.fill("input[name=fullName]", "Security Desk"); await client.fill("input[name=email]", `desk.${RUN}@coastalpharma.test`);
    await client.getByLabel("Manage alerts").check(); await client.getByRole("button", { name: "Send invitation" }).click();
    await client.getByText("Email delivery is not configured").waitFor(); await client.getByRole("button", { name: "Done" }).click();
    await client.getByText(`desk.${RUN}@coastalpharma.test`).waitFor(); await client.screenshot({ path: `${OUT}/10-client-users.png` }); });
  await step("client dashboard renders honest empty states", async () => {
    await client.goto(`${BASE}/app`); await client.getByText("No AI detections recorded").waitFor(); await client.screenshot({ path: `${OUT}/11-client-dashboard.png` }); });
  await step("client admin cannot open Super Admin area", async () => { await client.goto(`${BASE}/admin`); await client.waitForURL(`${BASE}/app`); });
  await step("subscription page shows plan", async () => { await client.goto(`${BASE}/app/subscription`); await client.getByText("Professional").first().waitFor(); await client.getByText("18").first().waitFor();
    await client.screenshot({ path: `${OUT}/12-client-subscription.png` }); });

  // ---------------- Viewer (demo)
  const viewerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const viewer = await newPage(viewerCtx);
  await step("viewer sees restricted navigation", async () => {
    await viewer.goto(`${BASE}/login`); await viewer.fill("input[name=email]", "viewer@sunrise.demo"); await viewer.fill("input[name=password]", DEMO_PASSWORD);
    await viewer.getByRole("button", { name: "Sign in" }).click(); await viewer.waitForURL(`${BASE}/app`);
    await viewer.getByText("authorised to view").waitFor();
    if (await viewer.getByRole("link", { name: "Team", exact: true }).count()) throw new Error("viewer can see Users nav");
    if (await viewer.getByRole("link", { name: /Subscription|Plan and billing/ }).count()) throw new Error("viewer can see billing nav");
    await viewer.goto(`${BASE}/app/users`); await viewer.getByText("You do not have permission").waitFor(); });

  // ---------------- Suspension ends sessions
  await step("suspending client signs its users out", async () => {
    await admin.goto(`${BASE}/admin/clients?`); await admin.getByRole("link", { name: `Coastal Pharma ${RUN}` }).click();
    await admin.getByRole("button", { name: "Suspend" }).click(); await admin.fill("input[name=reason]", "E2E test suspension");
    await admin.getByRole("button", { name: "Suspend client" }).click(); await admin.getByRole("button", { name: "Activate" }).waitFor();
    await client.goto(`${BASE}/app`); await client.waitForURL(/\/login/);
    await admin.getByRole("button", { name: "Activate" }).click(); await admin.getByRole("button", { name: "Suspend" }).waitFor(); });

  // ---------------- Mobile
  const mob = await newPage(await browser.newContext({ ...require("playwright").devices["iPhone 13"] }));
  await step("mobile home + login", async () => { await mob.goto(BASE); await mob.screenshot({ path: `${OUT}/13-mobile-home.png` });
    await mob.goto(`${BASE}/login`); await mob.fill("input[name=email]", "admin@sunrise.demo"); await mob.fill("input[name=password]", DEMO_PASSWORD);
    await mob.getByRole("button", { name: "Sign in" }).click(); await mob.waitForURL(`${BASE}/app`); await mob.getByText("Welcome").waitFor();
    await mob.screenshot({ path: `${OUT}/14-mobile-dashboard.png` }); });

  await browser.close();
  process.exitCode = results.some((r) => r[0] === "FAIL") ? 1 : 0;
  for (const r of results) console.log(r.join("  "));
  console.log(`\n${results.filter((r) => r[0] === "PASS").length}/${results.length} passed`);
  console.log(`console/server errors: ${errors.length}`); errors.slice(0, 20).forEach((e) => console.log("  " + e));
})();
