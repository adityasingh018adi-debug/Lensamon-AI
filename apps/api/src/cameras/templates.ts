/**
 * Common RTSP path patterns by manufacturer. These are the vendors' usual defaults and can
 * differ by model and firmware, so the wizard always tests the result before saving.
 */
export type VendorTemplate = {
  id: string;
  label: string;
  defaultPort: number;
  main: string;   // {ch} = channel number (1-based)
  sub: string | null;
  note?: string;
};

export const VENDOR_TEMPLATES: readonly VendorTemplate[] = [
  { id: "hikvision", label: "Hikvision / Hilook (camera or NVR)", defaultPort: 554, main: "/Streaming/Channels/{ch}01", sub: "/Streaming/Channels/{ch}02" },
  { id: "dahua", label: "Dahua / CP Plus / Imou (camera or NVR)", defaultPort: 554, main: "/cam/realmonitor?channel={ch}&subtype=0", sub: "/cam/realmonitor?channel={ch}&subtype=1" },
  { id: "uniview", label: "Uniview (UNV)", defaultPort: 554, main: "/unicast/c{ch}/s0/live", sub: "/unicast/c{ch}/s1/live" },
  { id: "axis", label: "Axis", defaultPort: 554, main: "/axis-media/media.amp?camera={ch}", sub: "/axis-media/media.amp?camera={ch}&resolution=640x360" },
  { id: "tplink", label: "TP-Link VIGI / Tapo", defaultPort: 554, main: "/stream1", sub: "/stream2", note: "Single cameras only; channel is ignored." },
  { id: "hanwha", label: "Hanwha (Samsung Wisenet)", defaultPort: 554, main: "/profile2/media.smp", sub: "/profile3/media.smp", note: "Profile numbers depend on the camera setup." },
  { id: "custom", label: "Other / enter path manually", defaultPort: 554, main: "", sub: null },
];

export function applyTemplate(id: string, channel: number): { main: string; sub: string | null; port: number } | null {
  const t = VENDOR_TEMPLATES.find((v) => v.id === id);
  if (!t || t.id === "custom") return null;
  const ch = String(Math.max(1, Math.floor(channel)));
  return { main: t.main.replaceAll("{ch}", ch), sub: t.sub?.replaceAll("{ch}", ch) ?? null, port: t.defaultPort };
}

/** Validates a user-supplied RTSP path: must start with "/", no credentials, no control characters. */
export function normaliseRtspPath(p: string): string | null {
  const s = p.trim();
  if (!s) return null;
  const path = s.startsWith("/") ? s : `/${s}`;
  if (path.length > 300 || /[\s@\\\u0000-\u001f\u007f]/.test(path) || path.startsWith("//")) return null;
  return path;
}

/** Splits a full rtsp:// URL into parts so users can paste one; credentials in it are extracted, never stored in the path. */
export function parseRtspUrl(raw: string): { host: string; port: number; path: string; username: string | null; password: string | null } | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== "rtsp:" && u.protocol !== "rtsps:") return null;
  const path = normaliseRtspPath(`${u.pathname}${u.search}`) ?? "/";
  return {
    host: u.hostname.replace(/^\[|\]$/g, ""),
    port: u.port ? Number(u.port) : 554,
    path,
    username: u.username ? decodeURIComponent(u.username) : null,
    password: u.password ? decodeURIComponent(u.password) : null,
  };
}
