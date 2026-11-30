import { parseModelRef, type AiProviderId } from '@recycle-erp/shared';
import type { Env } from '../types';

const TIMEOUT_MS = 10_000;

export type TrackerModelSetting = 'llm_model' | 'candidate_llm_model';

/**
 * Which of the Reddit tracker's model settings run on a provider.
 * `off`: no tracker is configured here. `unknown`: one is, and it couldn't be
 * read, so the caller can't say the key is unused.
 */
export type TrackerUsage =
  | { state: 'off' }
  | { state: 'ok'; settings: TrackerModelSetting[] }
  | { state: 'unknown'; why: string };

export async function trackerSettingsUsing(env: Env, provider: AiProviderId): Promise<TrackerUsage> {
  const base = env.TRACKER_API_URL?.replace(/\/+$/, '');
  const token = env.TRACKER_API_TOKEN;
  if (!base || !token) return { state: 'off' };
  let settings: Record<string, unknown> | undefined;
  try {
    const res = await fetch(`${base}/api/settings`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { state: 'unknown', why: `the tracker answered ${res.status}` };
    settings = ((await res.json()) as { settings?: Record<string, unknown> } | null)?.settings;
  } catch {
    return { state: 'unknown', why: 'the tracker is unreachable' };
  }
  if (!settings || typeof settings.llm_model !== 'string') {
    return { state: 'unknown', why: 'the tracker’s settings couldn’t be read' };
  }
  const on = (ref: unknown) => typeof ref === 'string' && ref !== '' && parseModelRef(ref).provider === provider;
  // The candidate model only runs while a candidate prompt is on trial.
  const trial = typeof settings.candidate_eval_prompt === 'string' && settings.candidate_eval_prompt !== '';
  const out: TrackerModelSetting[] = [];
  if (on(settings.llm_model)) out.push('llm_model');
  if (trial && on(settings.candidate_llm_model)) out.push('candidate_llm_model');
  return { state: 'ok', settings: out };
}
