const { chromium } = require("playwright");
/**
 * Browser test of Phase 6 (reports, exports, camera/branch history, support tickets) against the
 * LAB stack (API + worker + web). The report screenshots use the clearly-labelled synthetic demo
 * history from apps/api/test/lab-history.ts ("… (demo history)" cameras in the [DEMO] company).
 *
 *   E2E_DEMO_PASSWORD=… E2E_OWNER_EMAIL=… E2E_OWNER_PASSWORD=… E2E_OWNER_TOTP_SECRET=… node e2e/reports.cjs
 */
const path = require("node:path");
const fs = require("node:fs");
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const OUT = process.env.E2E_SCREENSHOT_DIR ?? path.join(__dirname, "..", "docs", "screenshots", "phase6");
const { E2E_DEMO_PASSWORD: DEMO_PASSWORD, E2E_OWNER_EMAIL: OWNER, E2E_OWNER_PASSWORD: OWNER_PW } = process.env;
if (!DEMO_PASSWORD || !OWNER || !OWNER_PW) { console.error("Set E2E_DEMO_PASSWORD, E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const pages = new Set();
const step = async (name, fn) => { try { await fn(); results.push(["PASS", name]); } catch (e) {
  results.push(["FAIL", name, e.message.split("\n").slice(0, 2).join(" | ")]);
  let i = 0; for (const p of pages) await p.screenshot({ path: path.join(OUT, `fail-${results.length}-${i++}.png`) }).catch(() => {}); } };
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const twoFactor = require("./lib/two-factor.cjs");
/** The owner (Super Admin) must use two-factor sign-in: E2E_OWNER_TOTP_SECRET is its key. */
const login = (page, email, pw, landing) => twoFactor.login(page, BASE, email, pw, landing, email === OWNER ? process.env.E2E_OWNER_TOTP_SECRET : undefined);
const tag = (page, t) => page.evaluate((t) => {
  document.getElementById("e2e-tag")?.remove();
  const d = document.createElement("div"); d.id = "e2e-tag"; d.textContent = t;
  Object.assign(d.style, { position: "fixed", right: "12px", bottom: "12px", zIndex: 9999, padding: "4px 8px", font: "600 11px system-ui", color: "#111", background: "#fbb315", borderRadius: "4px" });
  document.body.appendChild(d);
}, t);
const shot = async (page, name, t) => { await tag(page, t); await page.screenshot({ path: path.join(OUT, name), fullPage: true }); };

/** Clicks a download link and returns { name, bytes }. */
async function download(page, label) {
  const [d] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: label }).click()]);
  const file = await d.path();
  return { name: d.suggestedFilename(), bytes: fs.readFileSync(file) };
}

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const newPage = async (opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true, ...opts });
    ctx.setDefaultTimeout(15000);
    const p = await ctx.newPage(); pages.add(p);
    p.on("console", (m) => m.type() === "error" && !/status of 4\d\d/.test(m.text()) && errors.push(`${p.url()} :: ${m.text()}`));
    p.on("pageerror", (e) => errors.push(`${p.url()} :: ${e.message}`));
    p.on("response", (r) => { if (r.url().includes("/api/") && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
    return p;
  };

  const admin = await newPage();
  let entranceId = null, ticketUrl = null;
  const subject = `Loading bay camera drops at night ${Date.now().toString(36)}`;

  await step("Client Admin opens Reports: key figures, charts and camera table", async () => {
    await login(admin, "admin@sunrise.demo", DEMO_PASSWORD, "/app");
    await admin.getByRole("link", { name: "Reports" }).click();
    await admin.waitForURL(`${BASE}/app/reports`);
    await admin.getByText("Camera uptime", { exact: true }).first().waitFor();
    await admin.locator('svg[aria-label="Alerts per day"]').waitFor();
    await admin.locator('svg[aria-label="Camera uptime per day"]').waitFor();
    const link = admin.getByRole("link", { name: "Entrance (demo history)" });
    await link.waitFor();
    entranceId = (await link.getAttribute("href")).split("/").pop();
    await shot(admin, "01-client-reports.png", "Client Admin · Reports (synthetic demo history)");
  });

  await step("Hover shows the priority breakdown; the table view lists each day", async () => {
    const svg = admin.locator('svg[aria-label="Alerts per day"]');
    const box = await svg.boundingBox();
    await admin.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6);
    await admin.getByText(/critical, \d+ high, \d+ medium, \d+ low/).first().waitFor();
    await admin.screenshot({ path: path.join(OUT, "02-chart-tooltip.png"), clip: { x: box.x - 20, y: box.y - 80, width: box.width + 40, height: box.height + 100 } });
    await admin.getByRole("button", { name: "Show table" }).first().click();
    await admin.getByRole("columnheader", { name: "Medium" }).first().waitFor();
    await admin.getByRole("button", { name: "Show chart" }).first().click();
  });

  await step("Exports download as PDF, Excel and CSV with real content", async () => {
    const pdf = await download(admin, "Download Monitoring summary (figures, daily, branches, cameras) as PDF");
    expect(/^lensmon-summary-\d{4}-\d{2}-\d{2}_to_\d{4}-\d{2}-\d{2}\.pdf$/.test(pdf.name), `pdf name ${pdf.name}`);
    expect(pdf.bytes.subarray(0, 5).toString() === "%PDF-", "not a PDF");
    const xlsx = await download(admin, "Download Camera uptime and activity as Excel");
    expect(xlsx.bytes.subarray(0, 2).toString() === "PK" && xlsx.name.endsWith(".xlsx"), "not an xlsx");
    const csv = await download(admin, "Download Alert log (every alert in the period) as CSV");
    const text = csv.bytes.toString("utf8");
    expect(text.startsWith("﻿First seen,Camera,Branch"), "csv header");
    expect(text.includes("(demo history)"), "csv rows");
  });

  await step("Camera history shows status changes", async () => {
    await admin.goto(`${BASE}/app/reports/cameras/${entranceId}`);
    await admin.getByRole("heading", { name: "Entrance (demo history): history" }).waitFor();
    await admin.getByText("Status changes").waitFor();
    await admin.getByRole("cell", { name: "Latest status" }).waitFor();
    await shot(admin, "03-camera-history.png", "Client Admin · Camera history");
  });

  await step("Branch history from the branches table", async () => {
    await admin.goto(`${BASE}/app/reports`);
    await admin.getByRole("link", { name: "Koregaon Park Store" }).click();
    await admin.getByRole("heading", { name: "Koregaon Park Store: history" }).waitFor();
    await admin.getByRole("link", { name: "Billing counter (demo history)" }).waitFor();
    expect(!(await admin.getByRole("link", { name: "Loading bay (demo history)" }).count()), "other branch camera shown");
    await shot(admin, "04-branch-history.png", "Client Admin · Branch history");
  });

  await step("Viewer sees only granted cameras; other camera history is refused", async () => {
    const r = await admin.evaluate(async (cam) => {
      const me = await (await fetch("/api/auth/me")).json();
      const users = await (await fetch("/api/tenant/users")).json();
      const v = users.users.find((u) => u.email === "viewer@sunrise.demo");
      const res = await fetch(`/api/tenant/users/${v.id}/camera-grants`, { method: "PUT", headers: { "content-type": "application/json", "x-csrf-token": me.csrfToken }, body: JSON.stringify({ cameraIds: [cam] }) });
      return res.status;
    }, entranceId);
    expect(r === 200, `grant status ${r}`);
    const viewer = await newPage();
    await login(viewer, "viewer@sunrise.demo", DEMO_PASSWORD, "/app");
    await viewer.goto(`${BASE}/app/reports`);
    await viewer.getByRole("link", { name: "Entrance (demo history)" }).waitFor();
    expect(!(await viewer.getByText("Loading bay (demo history)").count()), "viewer sees ungranted camera");
    expect(!(await viewer.getByText("AI frames analysed").count()), "viewer sees usage");
    await shot(viewer, "05-viewer-reports.png", "Client Viewer · only granted cameras");
    const other = await admin.evaluate(async () => (await (await fetch("/api/tenant/reports/filters")).json()).cameras.find((c) => c.name.startsWith("Loading bay")).id);
    await viewer.goto(`${BASE}/app/reports/cameras/${other}`);
    await viewer.getByText("Camera not found").waitFor();
    const exp = await viewer.evaluate(async (id) => (await fetch(`/api/tenant/reports/export?dataset=alerts&format=csv&cameraId=${id}`)).status, other);
    expect(exp === 404, `viewer export of ungranted camera: ${exp}`);
  });

  await step("Client opens a support ticket", async () => {
    await admin.goto(`${BASE}/app/support`);
    await admin.getByRole("button", { name: "New ticket" }).click();
    await admin.getByLabel("Subject").fill(subject);
    await admin.getByLabel("Category").selectOption("camera");
    await admin.getByLabel("Priority").selectOption("high");
    await admin.getByLabel("Message").fill("The Loading bay camera at Hinjewadi goes offline around 8 pm most nights. Power is stable.");
    await admin.getByRole("button", { name: "Send" }).click();
    await admin.waitForURL(/\/app\/support\/[0-9a-f-]{36}$/);
    ticketUrl = admin.url();
    await admin.getByText("Waiting for Lensmon AI").waitFor();
    await shot(admin, "06-client-ticket.png", "Client Admin · new support ticket");
  });

  const owner = await newPage();
  await step("Super Admin triages: internal note, assignment, reply and resolve", async () => {
    await login(owner, OWNER, OWNER_PW, "/admin");
    await owner.getByRole("link", { name: "Support tickets" }).click();
    await owner.getByRole("link", { name: subject }).click();
    await owner.getByRole("heading", { name: new RegExp(subject) }).waitFor();
    await owner.getByLabel("Assigned to").selectOption({ index: 1 });
    await owner.getByLabel("Internal note").check();
    await owner.locator("textarea").fill("Likely the NVR's nightly reboot; check its schedule.");
    await owner.getByRole("button", { name: "Add note" }).click();
    await owner.getByText("Internal note, not visible to the client").waitFor();
    await owner.getByLabel("Reply to client").check();
    await owner.locator("textarea").fill("Thanks. Your NVR restarts at 8 pm each night; please change its maintenance window. We have marked this resolved.");
    await owner.getByLabel("Status after reply").selectOption("resolved");
    await owner.getByRole("button", { name: "Send reply" }).click();
    await owner.getByText("Resolved", { exact: true }).first().waitFor();
    await shot(owner, "07-admin-ticket.png", "Super Admin · ticket with internal note");
  });

  await step("Client sees the reply but not the internal note", async () => {
    await admin.goto(ticketUrl);
    await admin.getByText("maintenance window").waitFor();
    expect(!(await admin.getByText("nightly reboot").count()), "internal note visible to client");
    await admin.getByText("Resolved", { exact: true }).first().waitFor();
    await shot(admin, "08-client-reply.png", "Client Admin · staff reply, internal note hidden");
  });

  await step("Super Admin platform report with client usage and export", async () => {
    await owner.goto(`${BASE}/admin/reports`);
    await owner.getByRole("heading", { name: "Platform reports" }).waitFor();
    await owner.getByRole("link", { name: "[DEMO] Sunrise Retail Pvt Ltd" }).waitFor();
    await shot(owner, "09-platform-reports.png", "Super Admin · Platform reports");
    const x = await download(owner, "Download Platform report (figures, clients, revenue by day) as Excel");
    expect(x.bytes.subarray(0, 2).toString() === "PK", "platform xlsx");
  });

  await step("Reports page works on a phone", async () => {
    const phone = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await login(phone, "admin@sunrise.demo", DEMO_PASSWORD, "/app");
    await phone.goto(`${BASE}/app/reports`);
    await phone.locator('svg[aria-label="Alerts per day"]').waitFor();
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow <= 1, `horizontal overflow ${overflow}px`);
    await phone.screenshot({ path: path.join(OUT, "10-mobile-reports.png") });
  });

  await browser.close();
  for (const r of results) console.log(r.join("  "));
  if (errors.length) { console.log("\nBrowser errors:"); for (const e of errors) console.log(" ", e); }
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed || errors.length ? 1 : 0);
})();
