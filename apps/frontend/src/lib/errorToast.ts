/**
 * Centralized error-surfacing helpers.
 *
 * Errors are shown in a blocking dialog, never a corner toast — a validation
 * message that fades after 2.6s is a message the user has to guess at. The
 * shell components (DesktopApp, MobileApp) register `window.__showErrorDialog`
 * (errors) and `window.__showToast` (success) on mount; any module can call
 * these helpers without being directly coupled to a React tree. Falls back to
 * console.error when no shell is mounted (tests, SSR, errors during initial
 * render).
 *
 * Usage:
 *   api.get(...).then(...).catch(handleFetchError)   // fetch failures
 *   showErrorDialog('Could not parse total cost')     // validation errors
 *   showErrorDialog(msg, ['Line 2: …', 'Line 4: …'])  // with per-item detail
 *
 * The LangProvider (lib/i18n.tsx) sets `__genericErrorMessage` to the
 * translated fallback so non-React modules surface localised text when an
 * error doesn't carry its own message.
 */

import { ApiError } from './api';
import { sendBeacon } from './beacon';

declare global {
  interface Window {
    __showToast?: (msg: string, tone?: 'success' | 'error' | 'warn') => void;
    __showErrorDialog?: (msg: string, details?: string[], title?: string) => void;
    __genericErrorMessage?: string;
    /** The viewer's words for a backend `error`, or undefined to show the
     *  backend's own text. Set by LangProvider (lib/i18n.tsx). */
    __localizeApiError?: (error: string, hasDetail: boolean) => string | undefined;
    __noConnection?: { title: string; msg: string };
  }
}

/** The request never reached the server: no signal, or the network dropped it. */
export function isNetworkError(err: unknown): boolean {
  if (err instanceof ApiError) return false;
  return err instanceof TypeError
    || (typeof navigator !== 'undefined' && navigator.onLine === false);
}

export function showErrorDialog(msg: string, details?: string[], title?: string): void {
  if (typeof window !== 'undefined' && typeof window.__showErrorDialog === 'function') {
    window.__showErrorDialog(msg, details, title);
  } else {
    console.error('[error]', msg, details ?? '');
  }
}

// A nudge, not a failure: nothing was attempted and nothing was lost, so it
// clears itself instead of taking a click. Errors still go to the dialog.
export function showWarnToast(msg: string): void {
  if (typeof window !== 'undefined' && typeof window.__showToast === 'function') {
    window.__showToast(msg, 'warn');
  } else {
    console.warn('[warn]', msg);
  }
}

// Something worked and the user should know where it went (e.g. "Saved 3
// lines to PO-1402"). Clears itself.
export function showSuccessToast(msg: string): void {
  if (typeof window !== 'undefined' && typeof window.__showToast === 'function') {
    window.__showToast(msg, 'success');
  } else {
    console.info('[success]', msg);
  }
}

// Reporting budget for one page load. A component that throws on every render
// would otherwise post as fast as it can paint, and the code that would throttle
// it is the code that just proved it was broken.
const REPORT_CAP = 5;
let reported = 0;
const seen = new Set<string>();

/**
 * Send a browser-side failure to the backend so it lands in the operator's log.
 *
 * Fire-and-forget by construction: `sendBeacon` never throws and never rejects,
 * so this cannot re-enter handleFetchError and loop. It also holds the report
 * when the endpoint 401s for want of a session — a crash on the login screen
 * used to be reported into a 401 and lost, which is the half of the stream
 * least likely to be reproducible on request. See lib/beacon.ts.
 */
export function reportClientError(report: {
  message: string;
  kind: 'fetch' | 'render';
  stack?: string;
  componentStack?: string;
  path?: string;
  method?: string;
  status?: number;
  requestId?: string;
}): void {
  if (typeof window === 'undefined') return;
  if (reported >= REPORT_CAP) return;

  // One report per distinct problem — a retry loop on one broken endpoint is
  // one fact, not fifty.
  const key = `${report.kind}:${report.message}:${report.path ?? ''}`;
  if (seen.has(key)) return;
  seen.add(key);
  reported++;

  sendBeacon('/api/client-errors', {
    ...report,
    href: window.location.href,
    userAgent: navigator.userAgent,
  });
}

export function handleFetchError(err: unknown): void {
  console.error(err);

  const api = err instanceof ApiError ? err : null;
  // The page they were on was closed to them and they have been moved off it,
  // which says it. Any other refusal is told, even when some other access
  // changed; so is a write, since the user's change was not saved.
  if (api?.pageLost && api.method === 'GET') return;
  const raw = err instanceof Error ? err.message : '';

  // The log greps on the machine code the dialog no longer shows.
  const code = (api?.body as { error?: unknown } | null | undefined)?.error;

  reportClientError({
    kind: 'fetch',
    message: (typeof code === 'string' && code) || raw || String(err),
    stack: err instanceof Error ? err.stack : undefined,
    path: api?.path,
    method: api?.method,
    status: api?.status,
    requestId: api?.requestId,
  });

  // "Failed to fetch" says nothing a person can act on; the cause is theirs to see.
  if (isNetworkError(err)) {
    const nc = typeof window !== 'undefined' ? window.__noConnection : undefined;
    showErrorDialog(nc?.msg ?? 'No connection. Check your signal and try again.', undefined, nc?.title);
    return;
  }

  const fallback = (typeof window !== 'undefined' && window.__genericErrorMessage)
    || 'Something went wrong. Please try again.';
  // The dialog's title is already "Something went wrong", so falling back to
  // the generic sentence printed the same thing twice and told the user
  // nothing. Anything we actually know beats repeating the headline.
  const msg = raw || fallback;

  // The reference the user can quote and we can grep. Only shown when the
  // backend answered — a request that never landed has no id to give — and
  // only for a fault of ours: a 4xx says what to change, and an id beside it
  // reads as a crash.
  const details: string[] = [];
  if (api?.requestId && api.status >= 500) {
    const where = api.path ? `${api.method ?? 'GET'} ${api.path}` : 'request';
    details.push(`${where} · ${api.requestId}`);
  }

  showErrorDialog(msg, details.length ? details : undefined);
}
