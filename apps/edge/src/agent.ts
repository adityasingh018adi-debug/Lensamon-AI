/**
 * Lensmon Edge agent v1.
 *
 * Runs on a small always-on computer at the customer's site (mini PC, NVR-side box, Raspberry Pi
 * class device with ffmpeg). It makes OUTBOUND connections only, so no port forwarding is needed:
 *   - HTTPS to the Lensmon API: enrol, fetch camera config, report health
 *   - RTSP(S) to the Lensmon gateway: push camera video (sub-stream always, main on demand)
 *
 *   lensmon-edge enroll --api https://app.lensmon.ai --code LM-XXXX-XXXX-XXXX
 *   lensmon-edge run
 *
 * Or in Docker: set LENSMON_API_URL and (first start only) LENSMON_ENROLL_CODE.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { probeCamera, type ProbeReport } from "../../api/src/cameras/probe.js";
import { cameraImaging, type ImagingChange, type ImagingResult } from "../../api/src/cameras/imaging.js";
import { Relay } from "./relay.js";

export const AGENT_VERSION = "1.1.0";

type State = { apiUrl: string; deviceId: string; deviceToken: string; name: string };
type CameraCfg = {
  id: string; name: string; protocol: "rtsp" | "onvif" | "nvr_channel"; host: string; rtspPort: number;
  rtspPath: string | null; rtspSubPath: string | null; onvifPort: number | null; rtspTransport: "tcp" | "udp";
  username: string | null; password: string | null; publish: { main: string; sub: string };
};
type Config = { pollSeconds: number; healthSeconds: number; liveVideo: boolean; gateway: { rtspUrl: string; user: string }; cameras: CameraCfg[] };

// os.homedir() works on Windows too (HOME is usually unset there). Set LENSMON_DATA_DIR to a fixed folder when the
// agent runs as a service, so enrolment and the service use the same file.
const stateFile = process.env.LENSMON_STATE_FILE ?? join(process.env.LENSMON_DATA_DIR ?? join(homedir(), ".lensmon-edge"), "state.json");
const log = {
  info: (m: string) => console.log(`${new Date().toISOString()} INFO  ${m}`),
  warn: (m: string) => console.warn(`${new Date().toISOString()} WARN  ${m}`),
  error: (m: string) => console.error(`${new Date().toISOString()} ERROR ${m}`),
};

function loadState(): State | null {
  if (!existsSync(stateFile)) return null;
  return JSON.parse(readFileSync(stateFile, "utf8"));
}
function saveState(s: State) {
  mkdirSync(dirname(stateFile), { recursive: true, mode: 0o700 });
  writeFileSync(stateFile, JSON.stringify(s, null, 2), { mode: 0o600 });
  chmodSync(stateFile, 0o600); // the device token is a secret (on Windows, protect the folder with icacls instead)
}

async function api<T>(state: Pick<State, "apiUrl"> & Partial<State>, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${state.apiUrl.replace(/\/$/, "")}/api/edge/v1${path}`, {
    method,
    headers: {
      "Content-Type": "application/json", "X-Agent-Version": AGENT_VERSION, "User-Agent": `LensmonEdge/${AGENT_VERSION}`,
      ...(state.deviceToken ? { Authorization: `Bearer ${state.deviceToken}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw Object.assign(new Error(json?.error?.message ?? `HTTP ${res.status}`), { status: res.status });
  return json as T;
}

export async function enroll(apiUrl: string, code: string): Promise<State> {
  if (!/^https:\/\//.test(apiUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(apiUrl) && process.env.LENSMON_ALLOW_INSECURE !== "1") {
    throw new Error("The API URL must use https:// (camera credentials are sent to this device).");
  }
  const r = await api<{ deviceId: string; name: string; deviceToken: string }>({ apiUrl }, "POST", "/enroll", { code, hostname: hostname(), agentVersion: AGENT_VERSION });
  const s = { apiUrl, deviceId: r.deviceId, deviceToken: r.deviceToken, name: r.name };
  saveState(s);
  log.info(`Enrolled as "${r.name}". Credentials saved to ${stateFile}`);
  return s;
}

const enc = encodeURIComponent;
const loginKey = (c: CameraCfg) => `${c.host}|${c.rtspPort}|${c.username ?? ""}|${c.password ?? ""}`;
const camUrl = (c: CameraCfg, path: string) =>
  `rtsp://${c.username ? `${enc(c.username)}:${enc(c.password ?? "")}@` : ""}${c.host.includes(":") ? `[${c.host}]` : c.host}:${c.rtspPort}${path}`;
const gatewayUrl = (cfg: Config, token: string, path: string) => {
  const u = new URL(cfg.gateway.rtspUrl);
  return `${u.protocol}//${enc(cfg.gateway.user)}:${enc(token)}@${u.host}/${path}`;
};

export class Agent {
  private cfg: Config | null = null;
  private relays = new Map<string, Relay>();
  private discovered = new Map<string, { main: string | null; sub: string | null }>();
  private wantedMain = new Set<string>();
  /** Camera id -> the login that last passed a check. */
  private loginChecked = new Map<string, string>();
  /** Cameras whose login was rejected: no relay, and no new check until this time (ms), so a wrong password cannot lock the recorder. */
  private authBackoff = new Map<string, { until: number; strikes: number; login: string }>();
  private timers: NodeJS.Timeout[] = [];
  private stopping = false;

  constructor(private state: State) {}

  async start() {
    log.info(`Lensmon Edge ${AGENT_VERSION} starting as "${this.state.name}"`);
    // Check logins before any video relay starts, so a wrong password costs one failed login, not one per channel.
    // After a power cut the PC is often up before the internet is, so keep asking instead of giving up.
    for (let wait = 2000; !this.stopping; wait = Math.min(wait * 2, 30_000)) {
      try { this.cfg = await api<Config>(this.state, "GET", "/config"); break; } catch (e) { this.onError(e); await new Promise((r) => setTimeout(r, wait)); }
    }
    if (this.stopping) return;
    try { await this.health(); } catch (e) { this.onError(e); }
    this.applyRelays();
    this.loop(() => this.refresh(), () => (this.cfg?.pollSeconds ?? 30) * 1000);
    this.loop(() => this.health(), () => (this.cfg?.healthSeconds ?? 60) * 1000);
    this.loop(() => this.demand(), () => 5000);
  }

  private loop(fn: () => Promise<void>, every: () => number) {
    const tick = async () => {
      if (this.stopping) return;
      try { await fn(); } catch (e) { this.onError(e); }
      this.timers.push(setTimeout(tick, every()));
    };
    this.timers.push(setTimeout(tick, every()));
  }

  private onError(e: unknown) {
    const status = (e as { status?: number }).status;
    if (status === 401) { log.error("This device's token was rejected (revoked?). Re-enrol it from Lensmon AI."); this.applyRelays(); }
    else log.warn(`API: ${(e as Error).message}`);
  }

  async refresh() {
    this.cfg = await api<Config>(this.state, "GET", "/config");
    // A changed address or login (edited in Lensmon AI) gets checked again straight away.
    for (const c of this.cfg.cameras) {
      const b = this.authBackoff.get(c.id);
      if (b && b.login !== loginKey(c)) this.authBackoff.delete(c.id);
    }
    this.applyRelays();
  }

  async demand() {
    if (!this.cfg) return;
    const d = await api<{ main: string[]; commands?: { id: string; cameraId: string; change: ImagingChange | null }[] }>(this.state, "GET", "/demand");
    for (const k of d.commands ?? []) void this.pictureSettings(k).catch((e) => this.onError(e));
    if (!this.cfg.liveVideo) return;
    const next = new Set(d.main);
    if ([...next].some((x) => !this.wantedMain.has(x)) || [...this.wantedMain].some((x) => !next.has(x))) {
      this.wantedMain = next;
      this.applyRelays();
    }
  }

  /** Reads or changes a camera's own picture settings (ONVIF) and reports the result. */
  async pictureSettings(k: { id: string; cameraId: string; change: ImagingChange | null }) {
    const c = this.cfg?.cameras.find((x) => x.id === k.cameraId);
    if (!c) return;
    const found = this.discovered.get(c.id);
    const r: ImagingResult = this.authBackoff.has(c.id)
      ? { ok: false, code: "auth_failed", message: "The recorder rejected this camera's login, so its settings were not opened." }
      : await cameraImaging({ protocol: c.protocol, host: c.host, onvifPort: c.onvifPort, path: c.rtspPath ?? found?.main ?? null, subPath: c.rtspSubPath ?? found?.sub ?? null, username: c.username, password: c.password }, k.change, { allowPrivate: true });
    log.info(`picture settings of ${c.name}: ${r.ok ? (k.change ? "changed" : "read") : r.code}`);
    await api(this.state, "POST", `/commands/${k.id}`, r);
  }

  /** Starts/stops relays so they match config + demand. Sub-streams always; main on demand (or if no sub). */
  applyRelays() {
    const want = new Map<string, { input: string; output: string; transport: "tcp" | "udp" }>();
    if (this.cfg?.liveVideo) {
      for (const c of this.cfg.cameras) {
        // Relay only cameras whose login has been checked and not rejected: retrying a rejected login only adds failed logins.
        if (this.loginChecked.get(c.id) !== loginKey(c) || this.authBackoff.has(c.id)) continue;
        const found = this.discovered.get(c.id);
        const main = c.rtspPath ?? found?.main ?? null;
        const sub = c.rtspSubPath ?? found?.sub ?? null;
        if (!main) continue; // ONVIF camera not discovered yet
        const add = (kind: "main" | "sub", path: string) =>
          want.set(`${c.id}/${kind}`, { input: camUrl(c, path), output: gatewayUrl(this.cfg!, this.state.deviceToken, c.publish[kind]), transport: c.rtspTransport });
        if (sub) add("sub", sub);
        if (!sub || this.wantedMain.has(c.id)) add("main", main);
      }
    }
    for (const [key, r] of this.relays) {
      const w = want.get(key);
      if (!w || w.input !== r.spec.input || w.output !== r.spec.output || w.transport !== r.spec.transport) {
        r.stop(); this.relays.delete(key); log.info(`relay ${key} stopped`);
      }
    }
    for (const [key, spec] of want) {
      if (this.relays.has(key)) continue;
      const r = new Relay(key, spec, undefined, { ...console, warn: (m: string) => log.warn(m) } as Console);
      this.relays.set(key, r);
      r.start();
      log.info(`relay ${key} started`);
    }
  }

  async health() {
    if (!this.cfg) return;
    const results = [];
    const now = Date.now();
    const known = new Set(this.cfg.cameras.map((c) => c.id));
    for (const id of this.authBackoff.keys()) if (!known.has(id)) this.authBackoff.delete(id);
    for (const id of this.loginChecked.keys()) if (!known.has(id)) this.loginChecked.delete(id);
    // One login check per recorder address while its login is being rejected, so the recorder sees one failure, not one per channel.
    const rejectedHosts = new Set<string>();
    for (const c of this.cfg.cameras) {
      const b = this.authBackoff.get(c.id);
      if (b && now < b.until) continue;
      const hostKey = loginKey(c);
      if (rejectedHosts.has(hostKey)) {
        this.markAuthFailed(c, now);
        results.push({ cameraId: c.id, ok: false, code: "auth_failed", message: "Same recorder login was just rejected; not retried." });
        continue;
      }
      let r: ProbeReport;
      try {
        r = await probeCamera({
          protocol: c.protocol, host: c.host, rtspPort: c.rtspPort, path: c.rtspPath, subPath: c.rtspSubPath,
          onvifPort: c.onvifPort, username: c.username, password: c.password, timeoutMs: 6000,
        }, { allowPrivate: true });
      } catch (e) {
        results.push({ cameraId: c.id, ok: false, code: "error", message: (e as Error).message.slice(0, 200) });
        continue;
      }
      if (r.code === "auth_failed") {
        rejectedHosts.add(hostKey);
        this.markAuthFailed(c, now);
      } else {
        const fresh = this.loginChecked.get(c.id) !== loginKey(c);
        this.loginChecked.set(c.id, loginKey(c));
        if (this.authBackoff.delete(c.id) || fresh) this.applyRelays();
      }
      if (r.ok && c.protocol === "onvif") {
        const before = this.discovered.get(c.id);
        this.discovered.set(c.id, { main: r.main?.path ?? null, sub: r.sub?.path ?? null });
        if (before?.main !== r.main?.path || before?.sub !== (r.sub?.path ?? null)) this.applyRelays();
      }
      const relayKey = `${c.id}/${(c.rtspSubPath ?? this.discovered.get(c.id)?.sub) ? "sub" : "main"}`;
      results.push({
        cameraId: c.id, ok: r.ok, code: r.code, message: r.message, latencyMs: r.main?.latencyMs ?? null,
        codec: r.main?.codec ?? null, width: r.main?.width ?? null, height: r.main?.height ?? null, fps: r.main?.fps ?? null,
        mainPath: r.main?.path ?? null, subPath: r.sub?.path ?? null, publishing: this.relays.get(relayKey)?.publishing ?? false,
      });
    }
    if (results.length) await api(this.state, "POST", "/health", { results });
    const ok = results.filter((r) => r.ok).length;
    log.info(`health: ${ok}/${results.length} cameras reachable, ${[...this.relays.values()].filter((r) => r.publishing).length} streams publishing`);
  }

  private markAuthFailed(c: CameraCfg, now: number) {
    const id = c.id;
    const strikes = (this.authBackoff.get(id)?.strikes ?? 0) + 1;
    // 5 min, 10, 20, then every 30 min. Editing the camera's login in Lensmon AI clears this at the next config refresh.
    this.authBackoff.set(id, { until: now + Math.min(30, 5 * 2 ** (strikes - 1)) * 60_000, strikes, login: loginKey(c) });
    if (strikes === 1) { log.warn(`camera ${id}: login rejected; pausing its video and checks to avoid locking the recorder`); this.applyRelays(); }
  }

  stop() {
    this.stopping = true;
    this.timers.forEach(clearTimeout);
    for (const r of this.relays.values()) r.stop();
    this.relays.clear();
  }
}

async function main() {
  const [cmd = "run", ...rest] = process.argv.slice(2);
  const arg = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
  if (cmd === "version") { console.log(AGENT_VERSION); return; }
  if (cmd === "enroll") {
    const apiUrl = arg("api") ?? process.env.LENSMON_API_URL;
    const code = arg("code") ?? process.env.LENSMON_ENROLL_CODE;
    if (!apiUrl || !code) throw new Error("Usage: lensmon-edge enroll --api https://app.lensmon.ai --code LM-XXXX-XXXX-XXXX");
    await enroll(apiUrl, code);
    return;
  }
  if (cmd !== "run") throw new Error(`Unknown command "${cmd}". Use: enroll | run | version`);
  let state = loadState();
  if (!state && process.env.LENSMON_API_URL && process.env.LENSMON_ENROLL_CODE) state = await enroll(process.env.LENSMON_API_URL, process.env.LENSMON_ENROLL_CODE);
  if (!state) throw new Error("Not enrolled yet. Run: lensmon-edge enroll --api <url> --code <code>");
  const agent = new Agent(state);
  const shutdown = () => { log.info("stopping"); agent.stop(); setTimeout(() => process.exit(0), 500); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  if (process.platform === "win32") process.on("SIGBREAK", shutdown); // console window closed / Ctrl+Break
  await agent.start();
}

if (process.argv[1] && /lensmon-edge|agent\.(ts|js|mjs)$/.test(process.argv[1])) {
  main().catch((e) => { log.error((e as Error).message); process.exit(1); });
}
