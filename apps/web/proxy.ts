import { NextResponse, type NextRequest } from "next/server";

/**
 * Content-Security-Policy with a fresh nonce per page request (Next.js applies the nonce to its
 * own scripts while rendering). 'strict-dynamic' lets scripts we trust load others, which is how
 * the Razorpay checkout script is added on the subscription page.
 *
 * style-src keeps 'unsafe-inline': React style attributes (charts, layout) need it, and style
 * injection is far less dangerous than script injection, which the nonce blocks.
 *
 * CSP_CONNECT_EXTRA: space-separated origins the browser may call besides this site, i.e. the
 * media gateway's WebRTC (WHEP) origin (MEDIA_PUBLIC_WEBRTC_URL). Read at request time.
 */
const RAZORPAY = "https://checkout.razorpay.com https://api.razorpay.com";

export function buildCsp(nonce: string, opts: { dev: boolean; connectExtra: string; https: boolean }) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${RAZORPAY}${opts.dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${RAZORPAY} https://lumberjack.razorpay.com ${opts.connectExtra}`.trim(),
    "media-src 'self' blob:",
    `frame-src ${RAZORPAY}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(opts.https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp(nonce, {
    dev: process.env.NODE_ENV === "development",
    connectExtra: process.env.CSP_CONNECT_EXTRA ?? "http://localhost:8889",
    https: request.nextUrl.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https",
  });
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [{
    source: "/((?!api|_next/static|_next/image|favicon.ico|favicon.svg).*)",
    missing: [
      { type: "header", key: "next-router-prefetch" },
      { type: "header", key: "purpose", value: "prefetch" },
    ],
  }],
};
