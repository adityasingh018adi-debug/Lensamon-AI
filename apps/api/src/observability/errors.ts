/**
 * Error reporting to Sentry (or a Sentry-compatible service such as self-hosted GlitchTip).
 * Off unless SENTRY_DSN is set.
 *
 * Only unexpected server errors (500s, crashed jobs) are reported, never validation or permission
 * errors. Reports carry no personal data: no cookies, headers, request bodies, query strings, IP
 * addresses or user details; ids in URLs are replaced by ":id". Performance tracing is off.
 */
import * as Sentry from "@sentry/node";

let enabled = false;

const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL = /[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}/gi;
export const scrubText = (s: string) => s.replace(ID, ":id").replace(EMAIL, "[email]");

export function scrubEvent<E extends Sentry.ErrorEvent>(event: E): E {
  delete event.user;
  if (event.request) {
    event.request = { method: event.request.method, url: event.request.url ? scrubText(event.request.url.split("?")[0]!) : undefined };
  }
  delete event.extra;
  if (event.breadcrumbs) event.breadcrumbs = [];
  if (event.message) event.message = scrubText(event.message);
  for (const ex of event.exception?.values ?? []) if (ex.value) ex.value = scrubText(ex.value);
  return event;
}

export function initErrorReporting(opts: { dsn?: string; environment: string; release?: string; service: "api" | "worker" }) {
  if (!opts.dsn) return false;
  Sentry.init({
    dsn: opts.dsn,
    environment: opts.environment,
    release: opts.release,
    serverName: opts.service,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    tracesSampleRate: 0,
    // Only crash handlers: no HTTP/DB auto-instrumentation, no breadcrumbs of requests or queries.
    defaultIntegrations: false,
    integrations: [Sentry.onUncaughtExceptionIntegration(), Sentry.onUnhandledRejectionIntegration()],
    beforeSend: (event) => scrubEvent(event),
  });
  Sentry.setTag("service", opts.service);
  enabled = true;
  return true;
}

export function reportError(err: unknown, context: { route?: string; method?: string; job?: string } = {}) {
  if (!enabled) return;
  Sentry.withScope((scope) => {
    if (context.route) scope.setTag("route", context.route);
    if (context.method) scope.setTag("method", context.method);
    if (context.job) scope.setTag("job", context.job);
    Sentry.captureException(err);
  });
}

export async function flushErrorReports(ms = 2000) {
  if (enabled) await Sentry.flush(ms);
}
