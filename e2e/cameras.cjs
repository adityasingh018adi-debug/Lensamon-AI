const { chromium } = require("playwright");
/**
 * Browser test of the Phase 3 camera features against a running LAB stack:
 * API + worker + web + MediaMTX gateway + an enrolled Edge agent relaying the lab camera simulator
 * (infra/lab/camera-sim.yml, an ffmpeg test pattern). See docs/deployment.md, "Camera lab".
 *
 *   E2E_BASE_URL=http://localhost:3000 E2E_DEMO_PASSWORD=... E2E_LAB_CAMERA="Lab test pattern (Edge)" node e2e/cameras.cjs
 *
 * Video in the screenshots is the lab test pattern, not a real camera. Screenshots go to docs/screenshots/phase3.
 */
const path = require("node:path");
const fs = require("node:fs");
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const OUT = process.env.E2E_SCREENSHOT_DIR ?? path.join(__dirname, "..", "docs", "screenshots", "phase3");
const DEMO_PASSWORD = process.env.E2E_DEMO_PASSWORD;
const CAM = process.env.E2E_LAB_CAMERA ?? "Lab test pattern (Edge)";
if (!DEMO_PASSWORD) { console.error("Set E2E_DEMO_PASSWORD"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const pages = new Set();
const step = async (name, fn) => { try { await fn(); results.push(["PASS", name]); } catch (e) {
  results.push(["FAIL", name, e.message.split("\n").slice(0, 2).join(" | ")]);
  let i = 0; for (const p of pages) await p.screenshot({ path: path.join(OUT, `fail-${results.length}-${i++}.png`) }).catch(() => {}); } };

/** Waits until a <video> in `scope` is actually rendering frames; returns its size. */
async function waitForVideo(page, scope, minWidth, timeout = 25000) {
  const handle = await page.waitForFunction(([sel, min]) => {
    const v = document.querySelector(sel);
    if (!v || v.readyState < 2 || v.videoWidth < min) return null;
    return { w: v.videoWidth, h: v.videoHeight, t: v.currentTime };
  }, [scope, minWidth], { timeout, polling: 250 });
  const first = await handle.jsonValue();
  await page.waitForTimeout(1500);
  const t2 = await page.$eval(scope, (v) => v.currentTime);
  if (!(t2 > first.t)) throw new Error("video is not advancing");
  return first;
}

async function login(page, email) {
  await page.goto(`${BASE}/login`); await page.fill("input[name=email]", email); await page.fill("input[name=password]", DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click(); await page.waitForURL(`${BASE}/app`);
}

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
  const label = (text) => admin.evaluate((t) => {
    const d = document.createElement("div"); d.textContent = t;
    Object.assign(d.style, { position: "fixed", right: "12px", bottom: "12px", zIndex: 9999, padding: "4px 8px", font: "600 11px system-ui", color: "#111", background: "#fbb315", borderRadius: "4px" });
    document.body.appendChild(d);
  }, text);

  let cameraUrl = null;
  await step("client admin logs in", () => login(admin, "admin@sunrise.demo"));
  await step("cameras list shows lab camera online", async () => {
    await admin.goto(`${BASE}/app/cameras`); const row = admin.getByRole("row").filter({ hasText: CAM });
    await row.getByText("Online").waitFor(); await row.getByText("1280×720").waitFor();
    cameraUrl = await row.getByRole("link", { name: CAM }).first().getAttribute("href");
    await label("Lab test: video source is a test pattern"); await admin.screenshot({ path: `${OUT}/01-cameras.png` }); });
  await step("live grid plays sub-stream over WebRTC", async () => {
    await admin.goto(`${BASE}/app/live`); await admin.getByRole("button", { name: "4 cameras" }).click();
    const size = await waitForVideo(admin, "#live-wall video", 320);
    await admin.getByText("LIVE").first().waitFor();
    await label(`Lab test pattern · sub-stream ${size.w}×${size.h}`); await admin.screenshot({ path: `${OUT}/02-live-grid.png` }); });
  await step("camera page plays full-quality stream (started on demand by Edge)", async () => {
    await admin.goto(`${BASE}${cameraUrl}`);
    const size = await waitForVideo(admin, "#detail-player video", 1280, 40000);
    await admin.getByText("LIVE · HD").waitFor(); await admin.getByText("Health checks, last 24 hours").waitFor();
    await label(`Lab test pattern · main stream ${size.w}×${size.h}`); await admin.screenshot({ path: `${OUT}/03-camera-detail.png` }); });
  await step("camera health page", async () => {
    await admin.goto(`${BASE}/app/health`); await admin.getByText("Edge devices online").waitFor(); await admin.getByRole("link", { name: CAM }).waitFor();
    await label("Lab test"); await admin.screenshot({ path: `${OUT}/04-health.png` }); });
  await step("wizard refuses a private address for a direct camera", async () => {
    await admin.goto(`${BASE}/app/cameras`); await admin.getByRole("button", { name: "Add camera" }).click();
    const dlg = admin.getByRole("dialog"); await dlg.getByPlaceholder("e.g. Main gate").fill("Rear gate");
    await dlg.getByText("Directly over the internet").click(); await dlg.getByRole("button", { name: "Continue" }).click();
    await dlg.locator("select").first().selectOption("hikvision"); await dlg.getByPlaceholder("cam.example.com").fill("192.168.1.64");
    await dlg.getByLabel("Username").fill("admin"); await dlg.getByLabel("Password").fill("not-a-real-password");
    await admin.screenshot({ path: `${OUT}/05-wizard-connection.png` });
    await dlg.getByRole("button", { name: "Continue" }).click();
    await dlg.getByText("private network address").first().waitFor();
    if (await dlg.getByRole("button", { name: "Save camera" }).isEnabled()) throw new Error("save enabled after failed test");
    await admin.screenshot({ path: `${OUT}/06-wizard-blocked.png` }); await dlg.getByRole("button", { name: "Back" }).click(); await dlg.getByRole("button", { name: "Back" }).click();
    await dlg.getByRole("button", { name: "Cancel" }).click(); });
  await step("edge device enrolment code shown once, then revoked", async () => {
    await admin.goto(`${BASE}/app/cameras/edge`); await admin.getByRole("row").filter({ hasText: "Lab Edge" }).getByText("Online").waitFor();
    await admin.getByRole("button", { name: "Add Edge device" }).click(); await admin.fill("input[name=name]", "E2E temporary device");
    await admin.getByRole("button", { name: "Create & get code" }).click();
    const code = await admin.locator(".font-mono.text-2xl").textContent();
    if (!/^LM-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code.trim())) throw new Error(`bad code ${code}`);
    await admin.getByLabel("Docker command").getByText("LENSMON_ENROLL_CODE").waitFor();
    await admin.screenshot({ path: `${OUT}/07-edge-enrol.png` }); await admin.getByRole("button", { name: "Done" }).click();
    const row = admin.getByRole("row").filter({ hasText: "E2E temporary device" }); await row.getByText("Waiting to enrol").waitFor();
    await admin.getByRole("button", { name: "Revoke E2E temporary device" }).click(); await admin.getByRole("button", { name: "Revoke device" }).click();
    await row.waitFor({ state: "detached" }); await admin.screenshot({ path: `${OUT}/08-edge-devices.png` }); });

  // ---------------- Viewer: no access until granted
  const vctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const viewer = await newPage(vctx);
  await step("viewer without a grant sees no cameras", async () => {
    await login(viewer, "viewer@sunrise.demo"); await viewer.goto(`${BASE}/app/cameras`); await viewer.getByText("No cameras have been shared with you").waitFor();
    const r = await viewer.request.post(`${BASE.replace(":3000", ":4000")}/api/tenant/cameras/${cameraUrl.split("/").pop()}/playback`, { data: { stream: "sub" } }).catch(() => null);
    if (r && r.status() < 400) throw new Error(`playback allowed without grant (${r.status()})`); });
  await step("admin grants the viewer access to the lab camera", async () => {
    await admin.goto(`${BASE}/app/users`); await admin.getByRole("button", { name: /Camera access for Rahul/ }).click();
    await admin.getByRole("dialog").getByLabel(new RegExp(CAM.replace(/[()]/g, "\\$&"))).check();
    await admin.screenshot({ path: `${OUT}/09-viewer-access.png` }); await admin.getByRole("button", { name: "Save access" }).click();
    await admin.getByRole("dialog").waitFor({ state: "detached" }); });
  await step("viewer can now watch it live", async () => {
    await viewer.goto(`${BASE}/app/live`); const size = await waitForVideo(viewer, "#live-wall video", 320);
    if (await viewer.getByRole("button", { name: "Add camera" }).count()) throw new Error("viewer sees Add camera");
    await viewer.evaluate((t) => { const d = document.createElement("div"); d.textContent = t; Object.assign(d.style, { position: "fixed", right: "12px", bottom: "12px", zIndex: 9999, padding: "4px 8px", font: "600 11px system-ui", color: "#111", background: "#fbb315", borderRadius: "4px" }); document.body.appendChild(d); }, `Viewer · lab test pattern ${size.w}×${size.h}`);
    await viewer.screenshot({ path: `${OUT}/10-viewer-live.png` }); });
  await step("removing the grant takes it away again", async () => {
    await admin.getByRole("button", { name: /Camera access for Rahul/ }).click();
    await admin.getByRole("dialog").getByLabel(new RegExp(CAM.replace(/[()]/g, "\\$&"))).uncheck(); await admin.getByRole("button", { name: "Save access" }).click();
    await admin.getByRole("dialog").waitFor({ state: "detached" });
    await viewer.goto(`${BASE}/app/cameras`); await viewer.getByText("No cameras have been shared with you").waitFor(); });

  await browser.close();
  process.exitCode = results.some((r) => r[0] === "FAIL") ? 1 : 0;
  for (const r of results) console.log(r.join("  "));
  console.log(`\n${results.filter((r) => r[0] === "PASS").length}/${results.length} passed`);
  // The full-quality stream is started on demand, so the gateway answers 404 for a few seconds while it starts; the player retries.
  const real = errors.filter((e) => !/\/app\/cameras\/[0-9a-f-]{36} :: Failed to load resource: .* 404/.test(e));
  console.log(`console/server errors: ${real.length} (+${errors.length - real.length} expected 404s while the HD stream started)`); real.slice(0, 20).forEach((e) => console.log("  " + e));
})();
