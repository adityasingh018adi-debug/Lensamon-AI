import type { NextConfig } from "next";

// The browser only ever talks to this origin. /api/* is proxied to the Lensmon API so the
// session cookie stays first-party (HttpOnly, SameSite) and no API host is exposed.
const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=(self \"https://checkout.razorpay.com\" \"https://api.razorpay.com\")" },
  // Browsers only honour HSTS over HTTPS, so this is harmless on plain-HTTP development.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  // Razorpay checkout may open payment pop-ups (UPI, 3-D Secure) that report back to this window.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
];
// Content-Security-Policy (with a per-request nonce) is set in proxy.ts.

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async rewrites() {
    // /api/internal/* (the media gateway's auth hook) is never proxied: only the gateway calls it, on the private network.
    return [{ source: "/api/:path((?!internal(?:/|$)).*)", destination: `${API_INTERNAL_URL}/api/:path` }];
  },
  async headers() {
    const noindex = [{ key: "X-Robots-Tag", value: "noindex, nofollow" }];
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] },
      ...["/app/:path*", "/admin/:path*", "/login", "/forgot-password", "/reset-password", "/accept-invite"].map((source) => ({ source, headers: noindex })),
    ];
  },
};

export default nextConfig;
