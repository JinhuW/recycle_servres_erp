import { Hono } from 'hono';
import type { ContentfulStatusCode, StatusCode } from 'hono/utils/http-status';
import { authMiddleware } from '../auth';
import { getDb } from '../db';
import { readsOpenTo } from '../lib/access';
import { log } from '../lib/log';
import { seal, unseal } from '../lib/sealed';
import { pushSecretToTracker, testRedditapisKey, trackerSecretsKey } from '../lib/trackerSecrets';
import type { Env, User } from '../types';

// ─── Reddit tracker proxy ─────────────────────────────────────────────────────
// Pass-through to the `trackers/reddit` admin API, so its bearer token never
// reaches the browser. tracker.view opens the reads the page is made of; the
// settings, the keys and every write are a manager's. Explicit allowlist
// rather than a catch-all: the tracker also exposes generic settings and requeue endpoints this UI has
// no business calling. Prompt trials get their own narrow routes
// (/prompt-candidate) for exactly that reason, and the four settings the
// Evaluate stage edits (the live model, the stall-alert threshold, the
// output-token cap and the low-credit threshold) are opened by key rather
// than through a `:key` param. Its LLM keys are only read here (`GET /llm-keys`).
// Self-applies authMiddleware (oauthAdmin pattern), so index.ts mounts it
// with a single app.route().

const TIMEOUT_MS = 10_000;

const PAGE_READS = /^\/api\/tracker\/(workers|rules|subreddits|matches|stats|prompt-stats|analytics|seen)$/;

const tracker = new Hono<{ Bindings: Env; Variables: { user: User } }>()
  .use('*', authMiddleware)
  .use('*', readsOpenTo('tracker.view', PAGE_READS));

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
// "Sync now": asks the tracker to reconcile its redditapis.com monitor with
// the subreddit list on its next pass.
tracker.post('/subreddits/vendor-sync', (c) =>
  forward(c, 'POST', '/api/subreddits/vendor-sync', false));
tracker.patch('/subreddits/:name', (c) =>
  forward(c, 'PATCH', `/api/subreddits/${encodeURIComponent(c.req.param('name'))}`, true));
tracker.delete('/subreddits/:name', (c) =>
  forward(c, 'DELETE', `/api/subreddits/${encodeURIComponent(c.req.param('name'))}`, false));

// ─── The tracker's redditapis.com key ─────────────────────────────────────────
// Not a pass-through: the key is pasted here, sealed in tracker_secrets and
// pushed to the tracker, which keeps its vendor monitor in step with the
// subreddit list. The name is fixed in the path, as the settings routes are,
// so this can't be used for another secret. No route returns the key.

const SECRET = 'redditapis_key';
const MAX_SECRET_LENGTH = 500;
const NO_SEAL_KEY = 'Keys can’t be stored until FB_POOL_KEY is set on the server';
const rlog = log.child({ module: 'tracker' });

tracker.get(`/secrets/${SECRET}`, async (c) => {
  const [row] = await getDb(c.env)<{ value_enc: string; last4: string; tracker_synced: boolean }[]>`
    SELECT value_enc, last4, tracker_synced FROM tracker_secrets WHERE name = ${SECRET}`;
  const sealKey = trackerSecretsKey(c.env);
  let readable = false;
  if (row && sealKey) {
    try {
      unseal(row.value_enc, sealKey);
      readable = true;
    } catch {
      // FB_POOL_KEY changed since the save: shown, so it can be pasted again.
    }
  }
  return c.json({
    configured: !!row,
    last4: row?.last4 ?? null,
    trackerSynced: row ? row.tracker_synced : null,
    unreadable: !!row && !readable,
    canStore: sealKey !== null,
  });
});

// Matched on the sealed value: a save that landed meanwhile owns the flag.
const recordSecretSync = (env: Env, sealed: string, synced: boolean) => getDb(env)`
  UPDATE tracker_secrets SET tracker_synced = ${synced} WHERE name = ${SECRET} AND value_enc = ${sealed}`;

tracker.put(`/secrets/${SECRET}`, async (c) => {
  const sealKey = trackerSecretsKey(c.env);
  if (!sealKey) return c.json({ error: NO_SEAL_KEY }, 503);
  const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
  const value = typeof body?.value === 'string' ? body.value.trim() : '';
  if (!value || value.length > MAX_SECRET_LENGTH || /\s/.test(value)) return c.json({ error: 'key required' }, 400);

  // Tested before it is stored: listing the monitor is free, and a typo is
  // caught here instead of as a sync that never works.
  try {
    await testRedditapisKey(value);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : 'redditapis.com refused this key' }, 400);
  }

  // Stored before the push, so a tracker that is down can't lose the save.
  const last4 = value.slice(-4);
  const sealed = seal(value, sealKey);
  await getDb(c.env)`
    INSERT INTO tracker_secrets (name, value_enc, last4, updated_by, tracker_synced)
    VALUES (${SECRET}, ${sealed}, ${last4}, ${c.var.user.id}, FALSE)
    ON CONFLICT (name) DO UPDATE SET
      value_enc = EXCLUDED.value_enc, last4 = EXCLUDED.last4, updated_by = EXCLUDED.updated_by,
      tracker_synced = FALSE, updated_at = NOW()`;
  const sync = await pushSecretToTracker(c.env, SECRET, value);
  await recordSecretSync(c.env, sealed, sync.trackerSynced);
  rlog.info('redditapis key saved', { trackerSynced: sync.trackerSynced });
  return c.json({ ok: true, last4, ...sync });
});

// Pushed first: with the row gone, nothing would say the tracker still holds
// the key. So a removal the tracker didn't take keeps the row, to try again.
tracker.delete(`/secrets/${SECRET}`, async (c) => {
  const sql = getDb(c.env);
  // The key this removal is about: one saved while the push is out is newer,
  // and its row stays.
  const [before] = await sql<{ value_enc: string }[]>`
    SELECT value_enc FROM tracker_secrets WHERE name = ${SECRET}`;
  const sync = await pushSecretToTracker(c.env, SECRET, null);
  if (sync.inUse) {
    // The tracker's post source runs on this key; its reason says what to change.
    return c.json({ error: `The tracker still needs this key: ${sync.trackerError}`, code: 'inUse' }, 409);
  }
  const hasTracker = !!c.env.TRACKER_API_URL && !!c.env.TRACKER_API_TOKEN;
  if (hasTracker && !sync.trackerSynced) {
    return c.json({ error: `The tracker still holds the key (${sync.trackerError}). Try again in a minute.` }, 502);
  }
  const removed = before
    ? await sql`DELETE FROM tracker_secrets WHERE name = ${SECRET} AND value_enc = ${before.value_enc} RETURNING name`
    : [];
  if (removed.length === 0) {
    // A key saved meanwhile owns the row, and the removal may have reached the
    // tracker after its push: have the page offer that push again.
    await sql`UPDATE tracker_secrets SET tracker_synced = FALSE WHERE name = ${SECRET}`;
  }
  rlog.info('redditapis key removed', { supersededBySave: removed.length === 0 && !!before });
  return c.json({ ok: true });
});

// Pushes the saved key to the tracker again.
tracker.post(`/secrets/${SECRET}/sync`, async (c) => {
  const [row] = await getDb(c.env)<{ value_enc: string }[]>`
    SELECT value_enc FROM tracker_secrets WHERE name = ${SECRET}`;
  if (!row) return c.json({ error: 'Nothing to sync: no key is saved here' }, 404);
  const sealKey = trackerSecretsKey(c.env);
  if (!sealKey) return c.json({ error: NO_SEAL_KEY }, 503);
  let plain: string;
  try {
    plain = unseal(row.value_enc, sealKey);
  } catch {
    return c.json({ error: 'The saved key can’t be read on this server; paste it again' }, 409);
  }
  const sync = await pushSecretToTracker(c.env, SECRET, plain);
  await recordSecretSync(c.env, row.value_enc, sync.trackerSynced);
  rlog.info('redditapis key re-synced', { trackerSynced: sync.trackerSynced });
  return c.json({ ok: true, ...sync });
});

export default tracker;
