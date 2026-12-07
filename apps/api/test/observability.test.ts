/**
 * Phase 8: Prometheus metrics and error reporting.
 * - Route labels are patterns, never ids; platform gauges carry no customer identifiers.
 * - The metrics endpoint is a separate server and the public API does not expose /metrics.
 * - Error reports are sent to a Sentry-compatible endpoint (a local fake here) with ids, emails,
 *   cookies, headers and bodies removed.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { Registry } from "prom-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { flushErrorReports, initErrorReporting, reportError, scrubText } from "../src/observability/errors.js";
import { instrumentJobs, instrumentPlatform, serveMetrics } from "../src/observability/metrics.js";
import { Agent, createTenant, makeApp, ORIGIN, PASSWORD, type TestCtx } from "./helpers.js";

let t: TestCtx;
let A: Awaited<ReturnType<typeof createTenant>>;
beforeAll(async () => {
  t = await makeApp();
  A = await createTenant(t.db, "Obs");
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

const get = (port: number, path: string) => fetch(`http://127.0.0.1:${port}${path}`);

describe("Prometheus metrics", () => {
  it("records requests by route pattern and status class, never by id", async () => {
    const admin = await new Agent(t.app).login(A.adminEmail);
    const id = randomUUID();
    await admin.get(`/api/tenant/cameras/${id}`);
    await admin.get("/api/tenant/branches");
    const text = await t.app.metricsRegistry.metrics();
    expect(text).toContain('route="/api/tenant/cameras/:id"');
    expect(text).toMatch(/lensmon_http_requests_total\{method="GET",route="\/api\/tenant\/branches",status_class="2xx",service="api"\} \d/);
    expect(text).toContain("lensmon_http_request_duration_seconds_bucket");
    expect(text).toContain('lensmon_db_pool_connections{state="total",service="api"}');
    expect(text).toContain("lensmon_process_cpu_seconds_total");
    expect(text).not.toContain(id);
    expect(text).not.toContain(A.adminEmail);
  });

  it("the public API does not serve metrics", async () => {
    expect((await t.app.inject({ method: "GET", url: "/metrics" })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/api/metrics" })).statusCode).toBe(404);
  });

  it("the metrics server answers only GET /metrics and /healthz, and is off when the port is 0", async () => {
    expect(serveMetrics(t.app.metricsRegistry, "127.0.0.1", 0)).toBeNull();
    const s = serveMetrics(t.app.metricsRegistry, "127.0.0.1", 39151)!;
    await new Promise((r) => s.once("listening", r));
    try {
      const m = await get(39151, "/metrics");
      expect(m.status).toBe(200);
      expect(m.headers.get("content-type")).toContain("text/plain");
      expect((await get(39151, "/healthz")).status).toBe(200);
      expect((await get(39151, "/")).status).toBe(404);
      expect((await fetch("http://127.0.0.1:39151/metrics", { method: "POST" })).status).toBe(404);
    } finally { s.close(); }
  });

  it("platform gauges count without naming customers; queue and job metrics", async () => {
    const reg = new Registry();
    instrumentPlatform(reg, t.db);
    const jobs = instrumentJobs(reg);
    jobs.watchQueue("billing", async () => ({ waiting: 2, active: 1, delayed: 0, failed: 3 }));
    jobs.completed("billing", 0.2);
    jobs.failed("billing");
    const text = await reg.metrics();
    expect(text).toContain("lensmon_platform_metrics_up 1");
    expect(text).toMatch(/lensmon_tenants\{status="active"\} \d+/);
    expect(text).toContain("lensmon_storage_deletions_waiting");
    expect(text).toContain('lensmon_queue_jobs{queue="billing",state="failed"} 3');
    expect(text).toContain('lensmon_jobs_total{queue="billing",result="failed"} 1');
    expect(text).toMatch(/lensmon_job_last_success_timestamp_seconds\{queue="billing"\} \d/);
    expect(text).not.toContain(A.id);
    expect(text).not.toContain("Obs Co");
  });
});

describe("error reporting (Sentry-compatible)", () => {
  let server: Server;
  const received: string[] = [];
  let port = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        let body = Buffer.concat(chunks);
        if (req.headers["content-encoding"] === "gzip") body = gunzipSync(body);
        received.push(body.toString());
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => { server.close(); });

  it("scrubs ids and emails from text", () => {
    expect(scrubText("user a.b@example.co.in on /api/tenant/cameras/0b7c1c9e-1a2b-4c3d-8e9f-001122334455/ai"))
      .toBe("user [email] on /api/tenant/cameras/:id/ai");
  });

  it("is off without a DSN; with one, an unexpected 500 is reported without personal data", async () => {
    expect(initErrorReporting({ environment: "test", service: "api" })).toBe(false);
    expect(initErrorReporting({ dsn: `http://publickey@127.0.0.1:${port}/1`, environment: "test", release: "r1", service: "api" })).toBe(true);

    const id = randomUUID();
    reportError(new Error(`could not load camera ${id} for owner ravi@example.com`), { route: "/api/tenant/cameras/:id", method: "GET" });
    await flushErrorReports(5000);
    const all = received.join("\n");
    expect(all).toContain("could not load camera :id for owner [email]");
    expect(all).toContain('"route":"/api/tenant/cameras/:id"');
    expect(all).toContain('"release":"r1"');
    expect(all).not.toContain(id);
    expect(all).not.toContain("ravi@example.com");
  });

  it("validation and permission errors are not reported; a crashing route is", async () => {
    received.length = 0;
    const admin = await new Agent(t.app).login(A.adminEmail);
    await admin.post("/api/tenant/branches", { name: "" }); // 400
    await admin.get("/api/platform/tenants"); // 403
    await flushErrorReports(2000);
    expect(received.join("")).not.toContain("exception");

    // An unexpected failure deep in a route: the settings store breaks during sign-in.
    const broken = await makeApp({ overrides: { settings: { get: async () => { throw new Error(`settings down for ${A.adminEmail}`); } } as never } });
    received.length = 0;
    const r = await broken.app.inject({ method: "POST", url: "/api/auth/login", headers: { origin: ORIGIN, cookie: "lm_session=secret-cookie-value" },
      payload: { email: A.adminEmail, password: PASSWORD } });
    expect(r.statusCode).toBe(500);
    expect(r.json().error.message).not.toContain("settings down");
    await flushErrorReports(5000);
    const all = received.join("\n");
    expect(all).toContain("settings down for [email]");
    expect(all).toContain('"route":"/api/auth/login"');
    expect(all).not.toContain(A.adminEmail);
    expect(all).not.toContain("secret-cookie-value");
    expect(all).not.toContain(PASSWORD);
    await broken.app.close(); await broken.db.close();
  });
});

describe("system status and real dependency checks", () => {
  it("Super Admin sees release, checks, database, evidence and queues; clients are refused", async () => {
    const { createSuperAdmin } = await import("./helpers.js");
    const sa = await createSuperAdmin(t.db);
    const owner = await new Agent(t.app).login(sa);
    const r = await owner.get("/api/platform/system");
    expect(r.statusCode, r.body).toBe(200);
    const s = r.json();
    expect(s.checks).toMatchObject({ database: "ok", email: "not_configured", object_storage: "not_configured" });
    expect(Number(s.database.bytes)).toBeGreaterThan(0);
    expect(s.database.migrations.latest).toMatch(/^\d{4}_.*\.sql$/);
    expect(s.database.largestTables.length).toBeGreaterThan(0);
    expect(s.queues.map((q: { name: string }) => q.name)).toContain("billing");
    expect(s.queues[0].status).toBe("unknown"); // no Redis in this test app
    const admin = await new Agent(t.app).login(A.adminEmail);
    expect((await admin.get("/api/platform/system")).statusCode).toBe(403);
  });

  it("email is checked against the SMTP server, not assumed", async () => {
    const net = await import("node:net");
    const { SmtpMailer } = await import("../src/lib/mailer.js");
    const { runHealthChecks, resetHealthCache } = await import("../src/observability/health.js");
    // Minimal SMTP server: greets, answers EHLO and QUIT.
    const smtp = net.createServer((sock) => {
      sock.write("220 test ESMTP\r\n");
      sock.on("data", (d) => {
        const line = d.toString();
        if (/^EHLO|^HELO/i.test(line)) sock.write("250-test\r\n250 OK\r\n");
        else if (/^QUIT/i.test(line)) { sock.write("221 bye\r\n"); sock.end(); }
        else sock.write("250 OK\r\n");
      });
    });
    await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
    const port = (smtp.address() as AddressInfo).port;
    try {
      resetHealthCache();
      const ok = await runHealthChecks({ ...t.app.deps, mailer: new SmtpMailer(`smtp://127.0.0.1:${port}`, "x@y.test") });
      expect(ok.checks.email).toBe("ok");
      resetHealthCache();
      const down = await runHealthChecks({ ...t.app.deps, mailer: new SmtpMailer("smtp://127.0.0.1:1", "x@y.test") });
      expect(down.checks.email).toBe("down");
      expect(down.healthy).toBe(true); // email problems are reported, not fatal for the API
    } finally { smtp.close(); resetHealthCache(); }
  });
});
