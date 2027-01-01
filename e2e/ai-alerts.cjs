const { chromium } = require("playwright");
/**
 * Browser test of the Phase 4 AI features against a running LAB stack:
 * API + worker + web + MediaMTX gateway + Edge agent + the AI service (services/ai), with the lab camera
 * simulator publishing a looped clip that shows a person for 15 s of every 25 s (see docs/ai-evaluation.md, "Lab run").
 *
 *   E2E_BASE_URL=http://localhost:3000 E2E_DEMO_PASSWORD=... E2E_LAB_CAMERA="Lab test pattern (Edge)" node e2e/ai-alerts.cjs
 *
 * The clip is a still photo from the public COCO dataset, not a customer camera. Screenshots go to docs/screenshots/phase4.
 */
const path = require("node:path");
const fs = require("node:fs");
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const OUT = process.env.E2E_SCREENSHOT_DIR ?? path.join(__dirname, "..", "docs", "screenshots", "phase4");
const DEMO_PASSWORD = process.env.E2E_DEMO_PASSWORD;
const CAM = process.env.E2E_LAB_CAMERA ?? "Lab test pattern (Edge)";
if (!DEMO_PASSWORD) { console.error("Set E2E_DEMO_PASSWORD"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const pages = new Set();
const step = async (name, fn) => { try { await fn(); results.push(["PASS", name]); } catch (e) {
  results.push(["FAIL", name, e.message.split("\n").slice(0, 2).join(" | ")]);
  let i = 0; for (const p of pages) await p.screenshot({ path: path.join(OUT, `fail-${results.length}-${i++}.png`) }).catch(() => {}); } };

async function login(page, email) {
  await page.goto(`${BASE}/login`); await page.fill("input[name=email]", email); await page.fill("input[name=password]", DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click(); await page.waitForURL(`${BASE}/app`);
}
const tag = (page, t) => page.evaluate((t) => {
  document.getElementById("e2e-tag")?.remove();
  const d = document.createElement("div"); d.id = "e2e-tag"; d.textContent = t;
  Object.assign(d.style, { position: "fixed", right: "12px", bottom: "12px", zIndex: 9999, padding: "4px 8px", font: "600 11px system-ui", color: "#111", background: "#fbb315", borderRadius: "4px" });
  document.body.appendChild(d);
}, t);

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const newPage = async (ctx) => {
    ctx.setDefaultTimeout(15000);
    const p = await ctx.newPage(); pages.add(p);
    p.on("console", (m) => m.type() === "error" && errors.push(`${p.url()} :: ${m.text()}`));
    p.on("pageerror", (e) => errors.push(`${p.url()} :: ${e.message}`));
    p.on("response", (r) => { if (r.url().includes("/api/") && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
    return p;
  };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const admin = await newPage(ctx);
  let cameraId = null;
  let alertUrl = null;

  await step("admin opens AI set-up and sees plan features and the model", async () => {
    await login(admin, "admin@sunrise.demo");
    await admin.getByRole("link", { name: "AI set-up" }).click();
    await admin.getByText("Included in your plan").waitFor();
    await admin.getByText("YOLOX-Tiny").waitFor();
    await admin.getByRole("link", { name: CAM }).waitFor();
    await tag(admin, "Lab test"); await admin.screenshot({ path: `${OUT}/01-ai-setup.png` });
  });

  await step("clean slate: remove rules and zones left by an earlier run", async () => {
    await admin.getByRole("link", { name: CAM }).click();
    await admin.waitForURL(/\/app\/cameras\/[0-9a-f-]{36}\/ai$/);
    cameraId = admin.url().split("/").slice(-2)[0];
    await admin.getByText("Alert rules").waitFor(); // page loaded (rule and zone lists rendered)
    admin.on("dialog", (d) => d.accept());
    // Rules first (a zone used by a rule cannot be deleted), then zones.
    for (const re of [/^Delete rule /, /^Delete (?!rule )/]) {
      for (let i = 0; i < 25; i++) {
        const b = admin.getByRole("button", { name: re });
        const n = await b.count(); if (!n) break;
        const total = await admin.locator("button[aria-label^='Delete']").count();
        await b.first().click(); await admin.waitForFunction((k) => document.querySelectorAll("button[aria-label^='Delete']").length < k, total);
      }
    }
    if (await admin.locator("button[aria-label^='Delete']").count()) throw new Error("rules or zones were left behind");
  });

  await step("draw a restricted zone on the live picture", async () => {
    await admin.waitForFunction(() => { const v = document.querySelector("video"); return v && v.readyState >= 2 && v.videoWidth > 0; }, null, { timeout: 30000 });
    // Still playing a few seconds later (a gateway that rejects the stream closes the session at once).
    const t1 = await admin.$eval("video", (v) => v.currentTime); await admin.waitForTimeout(3000);
    if (!((await admin.$eval("video", (v) => v.currentTime)) > t1) || !(await admin.getByText("LIVE").count())) throw new Error("live video did not keep playing");
    await admin.getByRole("button", { name: "Draw zone" }).click();
    const svg = admin.locator('svg[aria-label="Click on the picture to add zone corners"]');
    const b = await svg.boundingBox();
    for (const [x, y] of [[0.04, 0.42], [0.58, 0.42], [0.58, 0.97], [0.04, 0.97]]) await admin.mouse.click(b.x + b.width * x, b.y + b.height * y);
    await admin.getByLabel("Zone name").fill("Garden (restricted)");
    await tag(admin, "Lab clip: COCO photo, person appears every 25 s"); await admin.screenshot({ path: `${OUT}/02-draw-zone.png` });
    await admin.getByRole("button", { name: "Save zone" }).click();
    await admin.getByText("Zone saved.").waitFor();
  });

  await step("add an intrusion rule for the zone", async () => {
    await admin.getByRole("button", { name: "Add rule" }).click();
    const dlg = admin.getByRole("dialog", { name: "Add rule" });
    await dlg.getByLabel("What to detect").selectOption("intrusion");
    await dlg.getByLabel("Rule name").fill("Intrusion in the garden");
    await dlg.getByLabel("Restricted zone (required)").selectOption({ label: "Garden (restricted)" });
    await dlg.getByLabel("Quiet time after an alert (s)").fill("10");
    await dlg.getByLabel("Must last (seconds)").fill("2");
    await admin.screenshot({ path: `${OUT}/03-rule-editor.png` });
    await dlg.getByRole("button", { name: "Add rule" }).click();
    await admin.getByText(/Rule added/).waitFor();
  });

  await step("turn on AI analysis and the AI service starts analysing", async () => {
    const on = admin.getByRole("button", { name: "Turn on AI analysis" });
    if (await on.count()) { await on.click(); await admin.getByText("AI analysis turned on.").waitFor(); }
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      await admin.reload(); await admin.getByText(/AI analysis is on/).waitFor();
      if (await admin.getByText(/Last analysed .* frames\/s/).count()) break; // the first report can have 0 fps
      await admin.waitForTimeout(4000);
    }
    await admin.getByText(/Last analysed .* frames\/s/).waitFor({ timeout: 2000 });
    await admin.waitForFunction(() => { const v = document.querySelector("video"); return v && v.readyState >= 2; }, null, { timeout: 30000 });
    await tag(admin, "Lab test"); await admin.screenshot({ path: `${OUT}/04-camera-ai.png` });
  });

  await step("a real alert is raised and appears in the alerts centre", async () => {
    await admin.goto(`${BASE}/app/alerts`);
    const row = admin.getByRole("link", { name: /Intrusion/ }).first();
    await row.waitFor({ timeout: 120000 });
    await admin.locator('img[alt^="Snapshot"]').first().evaluate((i) => i.complete ? i : new Promise((r) => (i.onload = r)));
    await tag(admin, "Lab test: alert raised by the AI service"); await admin.screenshot({ path: `${OUT}/05-alerts-centre.png` });
  });

  await step("the notification bell shows the alert", async () => {
    await admin.reload();
    const bell = admin.getByRole("button", { name: /Notifications, \d+ unread/ });
    await bell.waitFor({ timeout: 40000 }); await bell.click();
    await admin.getByText("Open the alerts centre").waitFor();
    await admin.screenshot({ path: `${OUT}/06-notifications.png` });
    await admin.keyboard.press("Escape"); await admin.mouse.click(10, 880);
  });

  await step("alert detail shows the evidence snapshot and repeat detections are grouped", async () => {
    await admin.getByRole("link", { name: /Intrusion/ }).first().click();
    await admin.waitForURL(/\/app\/alerts\/[0-9a-f-]{36}$/); alertUrl = admin.url();
    const ok = await admin.locator('img[alt^="Evidence snapshot"]').evaluate((i) => new Promise((r) => i.complete ? r(i.naturalWidth) : (i.onload = () => r(i.naturalWidth))));
    if (!ok) throw new Error("snapshot did not load");
    // The person re-appears every 25 s and the rule's quiet time is 10 s: the next detection must join this alert.
    const deadline = Date.now() + 70000; let n = 1;
    while (Date.now() < deadline) {
      n = Number((await admin.locator("dt:has-text('Detections') + dd").textContent()) ?? 1);
      if (n >= 2) break;
      await admin.waitForTimeout(5000); await admin.reload();
    }
    if (n < 2) throw new Error(`still ${n} detection(s) after 70 s`);
    await tag(admin, `Lab test: ${n} detections grouped into one alert`); await admin.screenshot({ path: `${OUT}/07-alert-detail.png`, fullPage: true });
  });

  await step("acknowledge, confirm and comment; activity is recorded", async () => {
    await admin.getByRole("button", { name: "Acknowledge" }).click();
    await admin.getByText("acknowledged the alert").waitFor();
    await admin.getByRole("button", { name: "Yes, real event" }).click();
    await admin.getByText("confirmed it was a real event").waitFor();
    await admin.getByLabel("Note").fill("Lab test: checked the live view.");
    await admin.getByRole("button", { name: "Add comment" }).click();
    await admin.getByText("Lab test: checked the live view.").waitFor();
    await admin.getByRole("button", { name: "Resolve" }).click();
    await admin.getByText("resolved the alert").waitFor();
    await admin.screenshot({ path: `${OUT}/08-alert-actions.png` });
  });

  await step("alert email preference can be changed", async () => {
    await admin.goto(`${BASE}/app/settings`);
    await admin.getByLabel("Email me about").selectOption("medium");
    await admin.getByText("Saved.").waitFor();
    await admin.reload(); if (await admin.getByLabel("Email me about").inputValue() !== "medium") throw new Error("not saved");
    await admin.getByLabel("Email me about").selectOption("high");
  });

  await step("a viewer without access to the camera sees none of its alerts", async () => {
    const vctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    const viewer = await newPage(vctx);
    await login(viewer, "viewer@sunrise.demo");
    await viewer.goto(`${BASE}/app/alerts?`); await viewer.getByRole("combobox").first().selectOption("all");
    await viewer.getByText(/No alerts match these filters|No open alerts/).waitFor();
    if (await viewer.getByRole("link", { name: "AI set-up" }).count()) throw new Error("viewer sees AI set-up");
    const r = await viewer.request.get(`${BASE}/api/tenant/alerts/${alertUrl.split("/").pop()}`);
    if (r.status() !== 404) throw new Error(`viewer got ${r.status()} for the alert`);
    await vctx.close();
  });

  await step("turn AI off again (leaves the lab tidy)", async () => {
    await admin.goto(`${BASE}/app/cameras/${cameraId}/ai`);
    await admin.getByRole("button", { name: "Turn off" }).click(); await admin.getByText("AI analysis turned off.").waitFor();
  });

  await browser.close();
  process.exitCode = results.some((r) => r[0] === "FAIL") ? 1 : 0;
  for (const r of results) console.log(r.join("  "));
  console.log(`\n${results.filter((r) => r[0] === "PASS").length}/${results.length} passed`);
  if (errors.length) { console.log("\nBrowser errors:"); for (const e of errors) console.log(" ", e); }
})();
