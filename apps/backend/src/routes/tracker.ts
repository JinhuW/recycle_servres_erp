import { Hono } from 'hono';
import type { ContentfulStatusCode, StatusCode } from 'hono/utils/http-status';
import { authMiddleware } from '../auth';
import { log } from '../lib/log';
import { requireManager } from '../lib/role';
import type { Env, User } from '../types';

// ─── Reddit tracker proxy ─────────────────────────────────────────────────────
// Manager-only pass-through to the `trackers/reddit` admin API, so its bearer
// token never reaches the browser. Explicit allowlist rather than a catch-all:
// the tracker also exposes generic settings and requeue endpoints this UI has
// no business calling. Prompt trials get their own narrow routes
// (/prompt-candidate) for exactly that reason, and the four settings the
// Evaluate stage edits (the live model, the stall-alert threshold, the
// output-token cap and the low-credit threshold) are opened by key rather
// than through a `:key` param. Its LLM keys are only read here (`GET /llm-keys`).
// Self-applies authMiddleware (oauthAdmin pattern), so index.ts mounts it
// with a single app.route().

const TIMEOUT_MS = 10_000;

const tracker = new Hono<{ Bindings: Env; Variables: { user: User } }>()
  .use('*', authMiddleware)
  .use('*', requireManager);

// The tracker refusing *our* token (a stale TRACKER_API_TOKEN) must never
// reach the browser as a 401/403: the SPA reads a 401 from any /api route as
// "your session expired" and signs the manager out. It is a misconfiguration
// on this side, so it goes out as a 502 that names the fix — the same rule as
// the coordinator proxy.
const UPSTREAM_AUTH_REFUSED = 'The Reddit tracker refused the ERP’s credentials — check TRACKER_API_TOKEN';

// Statuses a Response may not carry a body on; building one with a body throws.
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

async function forward(
  c: {
    env: Env;
    req: { json(): Promise<unknown> };
    json: (body: unknown, status?: number) => Response;
    body: (data: null, status: StatusCode) => Response;
  },
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  withBody: boolean,
): Promise<Response> {
  const base = c.env.TRACKER_API_URL?.replace(/\/+$/, '');
  const token = c.env.TRACKER_API_TOKEN;
  if (!base || !token) {
    return c.json(
      { error: 'Tracker is not configured — set TRACKER_API_URL and TRACKER_API_TOKEN' },
      501,
    );
  }

  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  const init: RequestInit = { method, headers, signal: AbortSignal.timeout(TIMEOUT_MS) };
  if (withBody) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify((await c.req.json().catch(() => ({}))) ?? {});
  }

  let res: Response;
  try {
    res = await fetch(base + path, init);
  } catch {
    return c.json({ error: 'Tracker API is unreachable' }, 502);
  }

  if (res.status === 401 || res.status === 403) {
    log.warn('tracker upstream refused the request', { module: 'tracker', upstreamStatus: res.status, upstreamPath: path });
    return c.json({ error: UPSTREAM_AUTH_REFUSED }, 502);
  }
  if (NULL_BODY_STATUSES.has(res.status)) return c.body(null, res.status as StatusCode);
  // Pass the upstream body and status through verbatim: the tracker's 400s
  // carry actionable validation messages the UI shows as-is.
  const body = await res.json().catch(() => ({ error: `tracker returned ${res.status}` }));
  return c.json(body, res.status as ContentfulStatusCode);
}

tracker.get('/workers', (c) => {
  // Pass the filter/pagination params through untouched; the tracker
  // validates them.
  const query = new URL(c.req.url).search;
  return forward(c, 'GET', `/api/workers${query}`, false);
});
tracker.delete('/workers/:id', (c) =>
  forward(c, 'DELETE', `/api/workers/${encodeURIComponent(c.req.param('id'))}`, false));

tracker.get('/rules', (c) => forward(c, 'GET', '/api/rules', false));
tracker.post('/rules', (c) => forward(c, 'POST', '/api/rules', true));
tracker.patch('/rules/:id', (c) =>
  forward(c, 'PATCH', `/api/rules/${encodeURIComponent(c.req.param('id'))}`, true));
tracker.delete('/rules/:id', (c) =>
  forward(c, 'DELETE', `/api/rules/${encodeURIComponent(c.req.param('id'))}`, false));

tracker.get('/matches', (c) =>
  forward(c, 'GET', `/api/matches${new URL(c.req.url).search}`, false));
tracker.get('/stats', (c) =>
  forward(c, 'GET', `/api/stats${new URL(c.req.url).search}`, false));

tracker.get('/prompt-stats', (c) =>
  forward(c, 'GET', `/api/prompt-stats${new URL(c.req.url).search}`, false));
tracker.get('/analytics', (c) =>
  forward(c, 'GET', `/api/analytics${new URL(c.req.url).search}`, false));
tracker.get('/seen', (c) => forward(c, 'GET', '/api/seen', false));
tracker.put('/prompt-candidate', (c) => forward(c, 'PUT', '/api/prompt-candidate', true));
tracker.delete('/prompt-candidate', (c) => forward(c, 'DELETE', '/api/prompt-candidate', false));
tracker.post('/prompt-candidate/promote', (c) =>
  forward(c, 'POST', '/api/prompt-candidate/promote', false));
tracker.put('/settings/llm_model', (c) => forward(c, 'PUT', '/api/settings/llm_model', true));
tracker.get('/settings/eval_stall_alert_min', (c) =>
  forward(c, 'GET', '/api/settings/eval_stall_alert_min', false));
tracker.put('/settings/eval_stall_alert_min', (c) =>
  forward(c, 'PUT', '/api/settings/eval_stall_alert_min', true));
tracker.get('/settings/llm_max_tokens', (c) =>
  forward(c, 'GET', '/api/settings/llm_max_tokens', false));
tracker.put('/settings/llm_max_tokens', (c) =>
  forward(c, 'PUT', '/api/settings/llm_max_tokens', true));
tracker.get('/settings/llm_credit_alert_usd', (c) =>
  forward(c, 'GET', '/api/settings/llm_credit_alert_usd', false));
tracker.put('/settings/llm_credit_alert_usd', (c) =>
  forward(c, 'PUT', '/api/settings/llm_credit_alert_usd', true));
// Read-only: which providers the tracker itself holds a key for, so its model
// pickers offer only those. Keys are written server-side (ai/keys.ts), never
// through this proxy.
tracker.get('/llm-keys', (c) => forward(c, 'GET', '/api/llm-keys', false));

tracker.get('/subreddits', (c) => forward(c, 'GET', '/api/subreddits', false));
tracker.post('/subreddits', (c) => forward(c, 'POST', '/api/subreddits', true));
tracker.patch('/subreddits/:name', (c) =>
  forward(c, 'PATCH', `/api/subreddits/${encodeURIComponent(c.req.param('name'))}`, true));
tracker.delete('/subreddits/:name', (c) =>
  forward(c, 'DELETE', `/api/subreddits/${encodeURIComponent(c.req.param('name'))}`, false));

export default tracker;
