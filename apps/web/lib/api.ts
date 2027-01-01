"use client";
/** Thin fetch wrapper for the Lensmon API (same-origin via the /api proxy). */

let csrfToken: string | null = null;
export const setCsrfToken = (t: string | null) => { csrfToken = t; };

/** Shows the box that asks for a fresh authenticator code; resolves to null when the person cancels. */
type CodeAsker = (message: string, wrong: boolean) => Promise<string | null>;
let askCode: CodeAsker | null = null;
export const setCodeAsker = (fn: CodeAsker | null) => { askCode = fn; };

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal; /** Set by api() itself after asking for a code. */ otp?: string } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET" && csrfToken) headers["x-csrf-token"] = csrfToken;
  if (init.otp) headers["x-otp"] = init.otp;
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: "same-origin",
    cache: "no-store",
    signal: init.signal,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const e = data?.error ?? {};
    // A sensitive action: ask for a code from the phone, then send the same request again with it.
    if (res.status === 403 && askCode && (e.code === "otp_required" || e.code === "otp_invalid")) {
      const code = await askCode(e.message, e.code === "otp_invalid");
      if (code) return api<T>(path, { ...init, otp: code });
      throw new ApiError(403, "cancelled", "Cancelled. Nothing was changed.");
    }
    throw new ApiError(res.status, e.code ?? "error", e.message ?? `Request failed (${res.status})`, e.details);
  }
  return data as T;
}

/** Turns an API validation error into a readable sentence. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "validation_failed" && Array.isArray(err.details)) {
      return (err.details as { path: string; message: string }[]).map((d) => `${d.path || "Field"}: ${d.message}`).join(" · ");
    }
    return err.message;
  }
  return "Network error. Check your connection and try again.";
}
