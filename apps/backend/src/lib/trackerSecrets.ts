// Secrets the Reddit tracker needs for its own calls to other services:
// pasted on Monitors ▸ Reddit, stored sealed in tracker_secrets, and pushed
// to the tracker, which is the only reader. No route returns one.

import { hkdfSync } from 'node:crypto';
import type { Env } from '../types';
import { log } from './log';

export const TRACKER_SECRET_NAMES = ['redditapis_key'] as const;
export type TrackerSecretName = (typeof TRACKER_SECRET_NAMES)[number];

const TIMEOUT_MS = 10_000;
const slog = log.child({ module: 'tracker-secrets' });

/**
 * The sealing key: FB_POOL_KEY under its own label, as the AI keys do, so it
 * needs no variable of its own. Null when production has no FB_POOL_KEY;
 * outside production it comes from JWT_SECRET.
 */
export function trackerSecretsKey(env: Env): Buffer | null {
  const raw = env.FB_POOL_KEY?.trim();
  if (raw) return Buffer.from(hkdfSync('sha256', Buffer.from(raw, 'hex'), '', 'tracker-secrets', 32));
  if (env.NODE_ENV === 'production' || !env.JWT_SECRET) return null;
  return Buffer.from(hkdfSync('sha256', env.JWT_SECRET, '', 'tracker-secrets', 32));
}

/**
 * `inUse`: the tracker refused a removal (409) because a setting there still
 * needs the secret; `trackerError` is then the tracker's own reason.
 */
export type SecretSync = { trackerSynced: boolean; trackerError?: string; inUse?: boolean };

/**
 * Writes (or with null, removes) a secret on the Reddit tracker. Never
 * throws: the ERP's own save stands either way, and the page offers a retry.
 */
export async function pushSecretToTracker(
  env: Env, name: TrackerSecretName, plain: string | null,
): Promise<SecretSync> {
  const base = env.TRACKER_API_URL?.replace(/\/+$/, '');
  const token = env.TRACKER_API_TOKEN;
  if (!base || !token) return { trackerSynced: false, trackerError: 'Tracker is not configured' };
  try {
    const res = await fetch(`${base}/api/secrets/${name}`, {
      method: plain === null ? 'DELETE' : 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(plain === null ? {} : { body: JSON.stringify({ value: plain }) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return { trackerSynced: true };
    if (res.status === 404) {
      // A tracker from before the vendor sync has no such route, and so
      // nothing to remove.
      if (plain === null) return { trackerSynced: true };
      return { trackerSynced: false, trackerError: 'This tracker is too old to take the key; deploy it, then retry' };
    }
    if (res.status === 409 && plain === null) {
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      const why = typeof body?.error === 'string' ? body.error : 'a tracker setting still uses it';
      return { trackerSynced: false, trackerError: why, inUse: true };
    }
    slog.warn('tracker refused a secret push', { name, upstreamStatus: res.status });
    return { trackerSynced: false, trackerError: `Tracker answered ${res.status}` };
  } catch {
    slog.warn('tracker unreachable for a secret push', { name });
    return { trackerSynced: false, trackerError: 'Tracker API is unreachable' };
  }
}

/** One free call. Throws with the vendor's reason when the key is refused. */
export async function testRedditapisKey(key: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch('https://api.redditapis.com/api/reddit/monitor/list', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('redditapis.com couldn’t be reached to test this key');
  }
  if (res.status === 401 || res.status === 403) throw new Error('redditapis.com refused this key');
  if (!res.ok) throw new Error(`redditapis.com answered ${res.status}, so this key couldn’t be tested`);
}
