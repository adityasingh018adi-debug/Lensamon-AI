#!/usr/bin/env node
/**
 * Lensmon AI load test tool (no dependencies; Node 22+). LOAD TEST / SCRATCH SYSTEMS ONLY.
 *
 *   node deploy/loadtest/run.mjs <scenario> --fixtures fixtures.json --api http://api:4000 \
 *        --site https://lensmon.example --vus 100 --duration 60 [--think 250] [--snapshot-kb 60]
 *
 * Playback tokens in the fixtures are valid for starting a stream for 2 minutes; keep media runs shorter.
 *
 * Scenarios
 *   browse   signed-in client users: me, overview, cameras, alerts, AI overview, 30- and 365-day reports
 *   ingest   the AI service posting detections (POST /api/internal/ai/events), optionally with a JPEG
 *   media    MediaMTX asking whether a viewer's playback token may read a stream (POST /api/internal/media/auth)
 *   web      server-rendered public pages through Caddy and TLS (/, /pricing, /login)
 *   mixed    browse + ingest + media at once (VUs split 60/30/10)
 *
 * Each virtual user (VU) loops: request → wait --think ms. Browsing VUs each send their own
 * X-Forwarded-For (a different client network), as many customer sites would; the API's per-IP limit
 * (300 requests a minute) still applies to each one, and 429s are counted separately.
 * For a site on a private CA (Caddy's local CA in a lab), set NODE_EXTRA_CA_CERTS to its root certificate.
 * Fixtures (sessions, cameras, rules, playback paths) come from deploy/loadtest/fixtures.sh.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const args = process.argv.slice(2);
const scenario = args[0];
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i > 0 ? args[i + 1] : d; };
const fx = JSON.parse(readFileSync(opt("fixtures", "fixtures.json"), "utf8"));
const API = opt("api", "http://127.0.0.1:4000");
const SITE = opt("site", "https://localhost");
const VUS = Number(opt("vus", 50));
const DURATION = Number(opt("duration", 60)) * 1000;
const THINK = Number(opt("think", 250));
const SNAP_KB = Number(opt("snapshot-kb", 0));

const stats = new Map(); // name -> {lat: [], codes: {}}
const rec = (name, ms, code) => {
  let s = stats.get(name); if (!s) stats.set(name, (s = { lat: [], codes: {} }));
  s.lat.push(ms); s.codes[code] = (s.codes[code] ?? 0) + 1;
};
async function timed(name, url, init) {
  const t = performance.now();
  let code;
  try { const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }); await r.arrayBuffer(); code = r.status; }
  catch (e) { code = e.name === "TimeoutError" ? "timeout" : "error"; }
  rec(name, performance.now() - t, code);
  return code;
}
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const day = (offset) => new Date(Date.now() + 5.5 * 3600e3 - offset * 86400e3).toISOString().slice(0, 10);

const ipFor = (i) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
function browseVu(i) {
  const s = fx.sessions[i % fx.sessions.length];
  const headers = { cookie: `__Host-lm_session=${s.token}; lm_session=${s.token}`, "x-forwarded-for": ipFor(i + 1) };
  const routes = [
    [15, "me", "/api/auth/me"],
    [15, "overview", "/api/tenant/overview"],
    [15, "cameras", "/api/tenant/cameras"],
    [10, "alerts active", "/api/tenant/alerts?status=active"],
    [10, "alerts all", "/api/tenant/alerts?status=all"],
    [10, "ai overview", "/api/tenant/ai/overview", "client_admin"],
    [10, "report 30d", () => `/api/tenant/reports/summary?from=${day(30)}&to=${day(1)}`],
    [10, "report 365d", () => `/api/tenant/reports/summary?from=${day(365)}&to=${day(1)}`],
    [5, "notifications", "/api/tenant/notifications"],
  ];
  const mine = routes.filter((r) => !r[3] || r[3] === s.role); // viewers cannot open admin-only pages
  const total = mine.reduce((n, r) => n + r[0], 0);
  return async () => {
    let x = Math.random() * total;
    const [, name, path] = mine.find((r) => (x -= r[0]) < 0) ?? mine[0];
    await timed(`browse: ${name}`, API + (typeof path === "function" ? path() : path), { headers });
  };
}
let jpeg = null;
if (SNAP_KB > 0) { jpeg = Buffer.alloc(SNAP_KB * 1024, 7); jpeg[0] = 0xff; jpeg[1] = 0xd8; jpeg = jpeg.toString("base64"); }
function ingestVu() {
  const headers = { authorization: `Bearer ${fx.aiToken}`, "content-type": "application/json" };
  return async () => {
    const c = pick(fx.aiCameras);
    await timed(jpeg ? "ingest: event + snapshot" : "ingest: event", `${API}/api/internal/ai/events`, { method: "POST", headers, body: JSON.stringify({
      eventId: randomUUID(), cameraId: c.cameraId, ruleId: c.ruleId, detectionType: "person", label: "person",
      confidence: 0.6 + Math.random() * 0.39, bbox: [0.1, 0.1, 0.3, 0.5], objectCount: 1, trackId: Math.floor(Math.random() * 1e6),
      message: "Person detected (load test)", frameTs: new Date().toISOString(), inferenceMs: 40, snapshotJpeg: jpeg }) });
  };
}
function mediaVu() {
  const url = `${API}/api/internal/media/auth?key=${encodeURIComponent(fx.mediaHookSecret)}`;
  return async () => {
    const p = pick(fx.playback);
    await timed("media: playback check", url, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ip: "10.9.9.9", user: "", password: "", token: p.token, action: "read", path: p.path, protocol: "webrtc" }) });
  };
}
function webVu() {
  return async () => { const p = pick(["/", "/pricing", "/login"]); await timed(`web: ${p}`, SITE + p, {}); };
}

const makers = { browse: browseVu, ingest: ingestVu, media: mediaVu, web: webVu };
const plan = [];
for (let i = 0; i < VUS; i++) {
  if (scenario === "mixed") plan.push(i % 10 < 6 ? browseVu(i) : i % 10 < 9 ? ingestVu(i) : mediaVu(i));
  else if (makers[scenario]) plan.push(makers[scenario](i));
  else { console.error(`unknown scenario ${scenario}`); process.exit(2); }
}

const started = performance.now();
const end = Date.now() + DURATION;
await Promise.all(plan.map(async (step, i) => {
  await new Promise((r) => setTimeout(r, (i / VUS) * Math.min(5000, DURATION / 4))); // ramp up
  while (Date.now() < end) { await step(); if (THINK) await new Promise((r) => setTimeout(r, THINK * (0.5 + Math.random()))); }
}));
const secs = (performance.now() - started) / 1000;

const pct = (a, p) => a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
const rows = [];
let all = [], okAll = 0, totalAll = 0;
for (const [name, s] of [...stats].sort()) {
  const lat = s.lat.sort((a, b) => a - b); all = all.concat(lat);
  const ok = Object.entries(s.codes).filter(([c]) => /^2/.test(c)).reduce((n, [, v]) => n + v, 0);
  okAll += ok; totalAll += lat.length;
  rows.push({ name, n: lat.length, rps: lat.length / secs, p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: lat.at(-1), codes: s.codes, ok });
}
all.sort((a, b) => a - b);
const f = (x) => x.toFixed(x < 10 ? 1 : 0);
console.log(`\n### ${scenario}: ${VUS} VUs, ${Math.round(secs)} s, think ${THINK} ms${SNAP_KB ? `, ${SNAP_KB} KB snapshots` : ""}\n`);
console.log("| Request | Count | Req/s | p50 ms | p95 ms | p99 ms | max ms | Status codes |");
console.log("|---|---:|---:|---:|---:|---:|---:|---|");
for (const r of rows) console.log(`| ${r.name} | ${r.n} | ${r.rps.toFixed(1)} | ${f(r.p50)} | ${f(r.p95)} | ${f(r.p99)} | ${f(r.max)} | ${Object.entries(r.codes).map(([c, n]) => `${c}×${n}`).join(" ")} |`);
console.log(`| **All** | **${totalAll}** | **${(totalAll / secs).toFixed(1)}** | **${f(pct(all, 50))}** | **${f(pct(all, 95))}** | **${f(pct(all, 99))}** | **${f(all.at(-1))}** | ${((okAll / totalAll) * 100).toFixed(2)}% 2xx |`);
if (opt("json")) (await import("node:fs")).writeFileSync(opt("json"), JSON.stringify({ scenario, vus: VUS, secs, think: THINK, rows }, null, 2));
