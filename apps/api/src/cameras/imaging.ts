/**
 * Picture settings inside a camera or recorder, over the ONVIF Imaging service: brightness, contrast, exposure, WDR
 * and the infrared (IR) filter. Nothing outside the camera is touched: no lights, no relays, no movement.
 *
 * Runs on the server for directly connected cameras and on the site's Edge computer for the others. Only values inside
 * the range the camera itself reports are sent, and the settings from before are returned so they can be put back.
 */
import { z } from "zod";
import { find, OnvifClient, text, xmlEscape } from "./onvif.js";
import { resolveTarget, type ProbeOptions } from "./probe.js";

export const imagingChange = z.object({
  brightness: z.number().min(-1000).max(1000).optional(),
  contrast: z.number().min(-1000).max(1000).optional(),
  exposure: z.enum(["AUTO", "MANUAL"]).optional(),
  exposureTime: z.number().min(0).max(1e7).optional(),      // microseconds, for MANUAL
  wdr: z.enum(["ON", "OFF"]).optional(),
  wdrLevel: z.number().min(0).max(1000).optional(),
  irCut: z.enum(["ON", "OFF", "AUTO"]).optional(),
}).strict().refine((o) => Object.keys(o).length > 0, "Change at least one setting");
export type ImagingChange = z.infer<typeof imagingChange>;
export type ImagingSettings = ImagingChange;
type Range = { min: number; max: number };
export type ImagingOptions = { brightness?: Range; contrast?: Range; exposure?: string[]; exposureTime?: Range; wdr?: string[]; wdrLevel?: Range; irCut?: string[] };
export type ImagingResult =
  | { ok: true; before: ImagingSettings; after: ImagingSettings | null; options: ImagingOptions }
  | { ok: false; code: "auth_failed" | "not_supported" | "not_found" | "out_of_range" | "unreachable" | "refused"; message: string };
export type ImagingInput = { protocol: string; host: string; onvifPort: number | null; path: string | null; subPath: string | null; username: string | null; password: string | null };

const MESSAGE = {
  auth_failed: "The camera did not accept the login for ONVIF. Many recorders have a separate ONVIF user: turn it on there. Lensmon does not try again for 6 hours, so the login is not locked.",
  not_supported: "This camera or recorder does not offer picture settings over ONVIF. Change them in its own menu.",
  not_found: "Lensmon could not tell which channel of the recorder this camera is, so nothing was changed.",
  unreachable: "The camera's ONVIF service did not answer. Check that ONVIF is turned on, and its port.",
  refused: "The camera refused the new settings. Nothing was changed.",
};
const no = (code: Exclude<Extract<ImagingResult, { ok: false }>["code"], "out_of_range">): ImagingResult => ({ ok: false, code, message: MESSAGE[code] });

const n = (v: unknown) => { const t = text(v); return t == null || t === "" || !Number.isFinite(Number(t)) ? undefined : Number(t); };
const range = (v: unknown): Range | undefined => { const a = n(find(v, "Min")), b = n(find(v, "Max")); return a !== undefined && b !== undefined && b > a ? { min: a, max: b } : undefined; };
const list = (v: unknown) => { const l = [v].flat().map((x) => text(x)).filter((x): x is string => !!x); return l.length ? l : undefined; };
const tidy = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
/** The channel number in a recorder's stream path, e.g. ?channel=3&subtype=1 or /Streaming/Channels/301. */
const channelOf = (p: string) => /[?&]channel=(\d+)/i.exec(p)?.[1] ?? /\/Channels\/(\d+)\d\d(?:\D|$)/i.exec(p)?.[1] ?? null;

function parseSettings(doc: unknown): ImagingSettings {
  const s = find(doc, "ImagingSettings") ?? {}, e = s.Exposure ?? {}, w = s.WideDynamicRange ?? {};
  return tidy({ brightness: n(s.Brightness), contrast: n(s.Contrast), exposure: text(e.Mode) as never ?? undefined, exposureTime: n(e.ExposureTime), wdr: text(w.Mode) as never ?? undefined, wdrLevel: n(w.Level), irCut: text(s.IrCutFilter) as never ?? undefined });
}
function parseOptions(doc: unknown): ImagingOptions {
  const o = find(doc, "ImagingOptions") ?? {}, e = o.Exposure ?? {}, w = o.WideDynamicRange ?? {};
  return tidy({ brightness: range(o.Brightness), contrast: range(o.Contrast), exposure: list(e.Mode), exposureTime: range(e.ExposureTime), wdr: list(w.Mode), wdrLevel: range(w.Level), irCut: list(o.IrCutFilterModes) });
}

/** The first thing in the change that this camera does not allow. */
export function outOfRange(c: ImagingChange, o: ImagingOptions): string | null {
  const r = (name: string, v: number | undefined, x: Range | undefined) => (v === undefined ? null : !x ? `${name} cannot be changed on this camera.` : v < x.min || v > x.max ? `${name} must be between ${x.min} and ${x.max} on this camera.` : null);
  const m = (name: string, v: string | undefined, x: string[] | undefined) => (v === undefined || x?.includes(v) ? null : `${name} cannot be set to ${v.toLowerCase()} on this camera.`);
  return r("Brightness", c.brightness, o.brightness) ?? r("Contrast", c.contrast, o.contrast) ?? m("Exposure", c.exposure, o.exposure) ?? r("Exposure time", c.exposureTime, o.exposureTime)
    ?? m("WDR", c.wdr, o.wdr) ?? r("WDR level", c.wdrLevel, o.wdrLevel) ?? m("The IR filter", c.irCut, o.irCut)
    ?? (c.exposureTime !== undefined && c.exposure !== "MANUAL" ? "An exposure time needs manual exposure." : null);
}

/** Order matters: the ONVIF schema is a sequence. */
function toXml(c: ImagingChange) {
  const e = (tag: string, v: unknown) => (v === undefined ? "" : `<tt:${tag}>${xmlEscape(String(v))}</tt:${tag}>`);
  return e("Brightness", c.brightness) + e("Contrast", c.contrast)
    + (c.exposure ? `<tt:Exposure>${e("Mode", c.exposure)}${e("ExposureTime", c.exposureTime)}</tt:Exposure>` : "")
    + e("IrCutFilter", c.irCut) + (c.wdr ? `<tt:WideDynamicRange>${e("Mode", c.wdr)}${e("Level", c.wdrLevel)}</tt:WideDynamicRange>` : "");
}

export async function cameraImaging(i: ImagingInput, change: ImagingChange | null, opts: ProbeOptions & { timeoutMs?: number } = {}): Promise<ImagingResult> {
  const port = i.onvifPort ?? 80;
  const target = await resolveTarget(i.host, port, opts);
  if (!target.ok) return no("unreachable");
  const c = new OnvifClient({ address: target.address, port, hostHeader: i.host, username: i.username, password: i.password, timeoutMs: opts.timeoutMs ?? 8000 });
  const bad = (r: { kind: string }) => no(r.kind === "auth" ? "auth_failed" : "not_supported");
  try {
    await c.syncClock();
    const caps = await c.call("/onvif/device_service", "<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>");
    if (!caps.ok) return bad(caps);
    const path = (name: string) => { try { return new URL(text(find(find(caps.doc, name), "XAddr")) ?? "").pathname; } catch { return null; } };
    const imaging = path("Imaging"), media = path("Media") ?? "/onvif/media_service";
    if (!imaging) return no("not_supported");

    const prof = await c.call(media, "<trt:GetProfiles/>");
    if (!prof.ok) return bad(prof);
    const profiles = [find(prof.doc, "Profiles")].flat().filter(Boolean).slice(0, 128).map((p) => ({ token: String(p["@_token"] ?? ""), source: text(find(p.VideoSourceConfiguration, "SourceToken")) })).filter((p) => p.token && p.source);
    const sources = new Set(profiles.map((p) => p.source));
    let source = sources.size === 1 ? [...sources][0]! : null;
    if (!source) {
      // A recorder: find the profile whose stream address is this camera's. Never guess by order, or the wrong camera would change.
      const ours = [i.path, i.subPath].filter((p): p is string => !!p), channel = ours.map(channelOf).find(Boolean) ?? null;
      for (const p of profiles) {
        const u = await c.call(media, `<trt:GetStreamUri><trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup><trt:ProfileToken>${xmlEscape(p.token)}</trt:ProfileToken></trt:GetStreamUri>`);
        if (!u.ok) { if (u.kind === "auth") return no("auth_failed"); continue; }
        let full: string | null = null;
        try { const x = new URL(text(find(u.doc, "Uri")) ?? ""); full = x.pathname + x.search; } catch { /* not an address */ }
        if (full && (ours.some((o) => full === o) || (channel && channelOf(full) === channel))) { source = p.source!; break; }
      }
      if (!source) return no("not_found");
    }
    const token = `<timg:VideoSourceToken>${xmlEscape(source)}</timg:VideoSourceToken>`;
    const get = () => c.call(imaging, `<timg:GetImagingSettings>${token}</timg:GetImagingSettings>`);
    const now = await get(), opt = await c.call(imaging, `<timg:GetOptions>${token}</timg:GetOptions>`);
    if (!now.ok) return bad(now);
    if (!opt.ok) return bad(opt);
    const before = parseSettings(now.doc), options = parseOptions(opt.doc);
    if (!Object.keys(options).length) return no("not_supported");
    if (!change) return { ok: true, before, after: null, options };
    const wrong = outOfRange(change, options);
    if (wrong) return { ok: false, code: "out_of_range", message: wrong };
    const set = await c.call(imaging, `<timg:SetImagingSettings>${token}<timg:ImagingSettings>${toXml(change)}</timg:ImagingSettings><timg:ForcePersistence>true</timg:ForcePersistence></timg:SetImagingSettings>`);
    if (!set.ok) return set.kind === "auth" ? no("auth_failed") : no("refused");
    const again = await get();
    return { ok: true, before, after: again.ok ? parseSettings(again.doc) : { ...before, ...change }, options };
  } catch { return no("unreachable"); }
}
