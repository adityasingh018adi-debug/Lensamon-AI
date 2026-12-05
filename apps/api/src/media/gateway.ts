/**
 * Client for the MediaMTX control API. Only the API server and worker talk to it, over the
 * internal network; browsers only ever reach MediaMTX's WebRTC endpoint, with a signed token.
 */
export type PathConfig = {
  source: string;                  // "publisher" for Edge pushes, or rtsp://... to pull a direct camera
  sourceOnDemand?: boolean;
  sourceOnDemandStartTimeout?: string;
  sourceOnDemandCloseAfter?: string;
  rtspTransport?: "automatic" | "udp" | "tcp";
  maxReaders?: number;
};

export type PathRuntime = {
  name: string; online: boolean; available?: boolean; readerCount: number; inboundBytes?: number;
  tracks2?: Array<{ codec: string; codecProps?: Record<string, unknown> }>;
};

export interface Gateway {
  readonly enabled: boolean;
  upsertPath(name: string, conf: PathConfig): Promise<void>;
  deletePath(name: string): Promise<void>;
  getPath(name: string): Promise<PathRuntime | null>;
  listConfiguredPaths(prefix: string): Promise<string[]>;
  kickReaders(pathName: string): Promise<number>;
}

export class GatewayError extends Error {
  constructor(message: string, public status?: number) { super(message); }
}

export class MediaMtxGateway implements Gateway {
  readonly enabled = true;
  private auth: string;

  constructor(private baseUrl: string, user: string, password: string, private timeoutMs = 5000) {
    this.auth = "Basic " + Buffer.from(`${user}:${password}`).toString("base64");
  }

  private async req(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/v3${path}`, {
      method,
      headers: { Authorization: this.auth, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    }).catch((e) => { throw new GatewayError(`media gateway unreachable: ${(e as Error).message}`); });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
    return { status: res.status, json };
  }

  async upsertPath(name: string, conf: PathConfig): Promise<void> {
    // Replacing a path restarts its stream for everyone watching, so skip when nothing changed.
    const cur = await this.req("GET", `/config/paths/get/${name}`);
    if (cur.status === 200 && cur.json) {
      const same = (Object.keys(conf) as Array<keyof PathConfig>).every((k) => {
        const want = conf[k], have = cur.json[k];
        // MediaMTX echoes durations normalised (e.g. "10s"), which matches what we send.
        return String(want) === String(have);
      });
      if (same) return;
    }
    let r = await this.req("POST", `/config/paths/replace/${name}`, conf);
    if (r.status === 404 || (r.status === 400 && /not found|does not exist/i.test(r.json?.error ?? ""))) {
      r = await this.req("POST", `/config/paths/add/${name}`, conf);
    }
    if (r.status >= 300) throw new GatewayError(`could not configure stream ${name}: ${r.json?.error ?? r.status}`, r.status);
  }

  async deletePath(name: string): Promise<void> {
    const r = await this.req("DELETE", `/config/paths/delete/${name}`);
    if (r.status >= 300 && r.status !== 404 && !(r.status === 400 && /not found/i.test(r.json?.error ?? ""))) {
      throw new GatewayError(`could not remove stream ${name}: ${r.json?.error ?? r.status}`, r.status);
    }
  }

  async getPath(name: string): Promise<PathRuntime | null> {
    const r = await this.req("GET", `/paths/get/${name}`);
    if (r.status === 404 || r.status === 400) return null;
    if (r.status >= 300) throw new GatewayError(`could not read stream ${name}`, r.status);
    return { ...r.json, online: r.json?.online ?? r.json?.ready ?? false, readerCount: r.json?.readerCount ?? 0 };
  }

  async listConfiguredPaths(prefix: string): Promise<string[]> {
    const names: string[] = [];
    for (let page = 0; page < 1000; page++) {
      const r = await this.req("GET", `/config/paths/list?itemsPerPage=500&page=${page}`);
      if (r.status >= 300) throw new GatewayError("could not list streams", r.status);
      for (const it of r.json?.items ?? []) if (typeof it.name === "string" && it.name.startsWith(prefix)) names.push(it.name);
      if (page + 1 >= (r.json?.pageCount ?? 1)) break;
    }
    return names;
  }

  async kickReaders(pathName: string): Promise<number> {
    const r = await this.req("GET", `/webrtcsessions/list?itemsPerPage=1000`);
    if (r.status >= 300) return 0;
    let n = 0;
    for (const s of r.json?.items ?? []) {
      if (s.path === pathName) { await this.req("POST", `/webrtcsessions/kick/${s.id}`); n++; }
    }
    return n;
  }
}

/** Used when MEDIA_GATEWAY_ENABLED=false: camera management works, live video is reported as unavailable. */
export class DisabledGateway implements Gateway {
  readonly enabled = false;
  async upsertPath() {}
  async deletePath() {}
  async getPath() { return null; }
  async listConfiguredPaths() { return []; }
  async kickReaders() { return 0; }
}

export const streamPath = (cameraId: string, kind: "main" | "sub") => `cam/${cameraId}/${kind}`;
export const parseStreamPath = (p: string): { cameraId: string; kind: "main" | "sub" } | null => {
  const m = p.match(/^cam\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(main|sub)$/);
  return m ? { cameraId: m[1]!, kind: m[2] as "main" | "sub" } : null;
};
