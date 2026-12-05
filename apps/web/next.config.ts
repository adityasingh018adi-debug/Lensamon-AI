import type { NextConfig } from "next";

// The browser only ever talks to this origin. /api/* is proxied to the Lensmon API so the
// session cookie stays first-party (HttpOnly, SameSite) and no API host is exposed.
const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async rewrites() {
    // /api/internal/* (the media gateway's auth hook) is never proxied: only the gateway calls it, on the private network.
    return [{ source: "/api/:path((?!internal(?:/|$)).*)", destination: `${API_INTERNAL_URL}/api/:path` }];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
