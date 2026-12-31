/**
 * SSRF guard for "direct mode" camera connections (Phase 3 uses this before any probe).
 * Only public unicast addresses on camera-typical ports are allowed. Private-network cameras
 * must be connected through the on-site Edge agent instead.
 */
import { lookup } from "node:dns/promises";
import net from "node:net";

const ALLOWED_PORTS = new Set([80, 443, 554, 8554, 8080, 8443, ...Array.from({ length: 1000 }, (_, i) => 8000 + i)]);

const BLOCKED_V4: Array<[string, number]> = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];

const v4ToInt = (ip: string) => ip.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;

export function isBlockedAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const n = v4ToInt(ip);
    return BLOCKED_V4.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (n & mask) === (v4ToInt(base) & mask);
    });
  }
  if (net.isIPv6(ip)) {
    // The same address can be written many ways (::1, 0:0:0:0:0:0:0:1, ::ffff:7f00:1), so compare the canonical form.
    let canonical: string;
    try { canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1); } catch { return true; }
    const [g0, g1] = canonical.split(":").map((g) => parseInt(g || "0", 16)) as [number, number];
    // Only global unicast (2000::/3) is public. This leaves out loopback, IPv4-mapped, NAT64, unique-local, link-local, multicast.
    if (g0 < 0x2000 || g0 > 0x3fff) return true;
    if (g0 === 0x2002) return true; // 6to4 carries an IPv4 address
    return g0 === 0x2001 && (g1 < 0x200 || g1 === 0xdb8); // Teredo and other special-purpose ranges, documentation
  }
  return true;
}

export type EndpointCheck = { ok: true; addresses: string[] } | { ok: false; code: string; message: string };

export async function checkCameraEndpoint(
  host: string,
  port: number,
  resolve: (h: string) => Promise<string[]> = async (h) => (await lookup(h, { all: true })).map((a) => a.address),
): Promise<EndpointCheck> {
  if (!/^[a-zA-Z0-9.\-:]{1,253}$/.test(host)) return { ok: false, code: "invalid_host", message: "Host contains invalid characters." };
  if (!ALLOWED_PORTS.has(port)) return { ok: false, code: "port_not_allowed", message: `Port ${port} is not an allowed camera port.` };
  let addresses: string[];
  try {
    addresses = net.isIP(host) ? [host] : await resolve(host);
  } catch {
    return { ok: false, code: "dns_failed", message: "The camera host name could not be resolved." };
  }
  if (addresses.length === 0) return { ok: false, code: "dns_failed", message: "The camera host name could not be resolved." };
  // Every resolved address must be public, otherwise DNS tricks could point at internal hosts.
  if (addresses.some(isBlockedAddress)) {
    return {
      ok: false,
      code: "private_address",
      message: "This address is on a private or reserved network. Connect cameras on a local network through the Lensmon Edge agent.",
    };
  }
  return { ok: true, addresses };
}
