// Typed client for the Reddit tracker admin proxy (/api/tracker/*, manager-
// only). The backend forwards these calls to the `trackers/reddit` admin API
// with its bearer token; a 501 from any of them means the proxy env vars are
// unset.

import { TEXT_JSON_MODEL, type AiModel, type AiProviderStatus } from './aiModels';
import { api } from './api';
import { AI_PROVIDERS, isModelRef, type AiProviderId } from '@recycle-erp/shared';

export type TrackerWorkerRole = 'worker' | 'api';
export type LoopName = 'poll' | 'evaluate' | 'notify';
export type LoopStatus = { lastSuccessAt: string | null; lastWorkAt: string | null };

export type TrackerWorker = {
  workerId: string;
  role: TrackerWorkerRole;
  startedAt: string;
  lastHeartbeatAt: string;
  secondsSinceHeartbeat: number;
  // The api role runs no loops; workers report all three.
  loops: Partial<Record<LoopName, LoopStatus>>;
};

export type TrackerRule = {
  id: number;
  name: string;
  prompt: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

// snake_case on purpose: this row passes through the proxy verbatim from the
// tracker's GET /api/subreddits.
export type TrackerSubreddit = {
  name: string;
  enabled: boolean;
  poll_interval_seconds: number;
  next_poll_at: string | null;
  last_polled_at: string | null;
  last_status: string | null;
  consecutive_errors: number;
  claimed_by: string | null;
  // Where it stands on the redditapis.com monitor; null when not enabled or
  // not checked yet. Absent from a tracker older than the vendor sync.
  vendor_status?: VendorStatus | null;
  vendor_error?: string | null;
  vendor_checked_at?: string | null;
};

export type VendorStatus = 'synced' | 'pending' | 'refused';

// The tracker's own sync of its redditapis.com monitor with the list above.
export type TrackerVendor = {
  pollSource: 'reddit' | 'webhook';
  keyConfigured: boolean;
  monitorId: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  // Null before the first read, without a key, and from a tracker older than
  // the health read.
  health: VendorHealth | null;
  healthAt: string | null;
  healthError: string | null;
};

// What the vendor says about the monitor itself, read every five minutes. The
// full shape is the tracker's src/loops/vendorHealth.ts.
export type VendorHealth = {
  active: boolean;
  pausedReason: string | null;
  destination: string | null;
  destinationDetail: string | null;
  delivered24h: number | null;
  failed24h: number | null;
  suppressed24h: number | null;
  feeds: string | null;
  feedsLive: number | null;
  feedsExpected: number | null;
  feedsBehind: VendorFeedBehind[];
  coverage: string | null;
  missedEstimate: number | null;
  subredditsUsed: number | null;
  subredditsTotal: number | null;
};
export type VendorFeedBehind = { subreddit: string; state: string; lastPollAt: string | null; error: string | null };

const textOrNull = (x: unknown) => (typeof x === 'string' && x !== '' ? x : null);
const numberOrNull = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

function parseVendorHealth(raw: unknown): VendorHealth | null {
  if (!raw || typeof raw !== 'object') return null;
  const h = raw as Record<string, unknown>;
  if (typeof h.active !== 'boolean') return null;
  return {
    active: h.active,
    pausedReason: textOrNull(h.pausedReason),
    destination: textOrNull(h.destination),
    destinationDetail: textOrNull(h.destinationDetail),
    delivered24h: numberOrNull(h.delivered24h),
    failed24h: numberOrNull(h.failed24h),
    suppressed24h: numberOrNull(h.suppressed24h),
    feeds: textOrNull(h.feeds),
    feedsLive: numberOrNull(h.feedsLive),
    feedsExpected: numberOrNull(h.feedsExpected),
    feedsBehind: (Array.isArray(h.feedsBehind) ? h.feedsBehind as Record<string, unknown>[] : []).map(f => ({
      subreddit: String(f.subreddit ?? ''),
      state: String(f.state ?? ''),
      lastPollAt: textOrNull(f.lastPollAt),
      error: textOrNull(f.error),
    })),
    coverage: textOrNull(h.coverage),
    missedEstimate: numberOrNull(h.missedEstimate),
    subredditsUsed: numberOrNull(h.subredditsUsed),
    subredditsTotal: numberOrNull(h.subredditsTotal),
  };
}

/** The monitor is paused, or has no webhook to deliver to: no post arrives. */
export const vendorStopped = (h: VendorHealth): boolean =>
  !h.active || (h.destination !== null && h.destination !== 'ok');

/** The vendor's trouble with one subreddit's feed, if it reports any. */
export const feedBehind = (vendor: TrackerVendor | null, name: string): VendorFeedBehind | null =>
  vendor?.health?.feedsBehind.find(f => f.subreddit.toLowerCase() === name.toLowerCase()) ?? null;

/** Null for a tracker older than the vendor sync, which sends no `vendor`. */
export function parseVendor(raw: unknown): TrackerVendor | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  return {
    pollSource: v.pollSource === 'webhook' ? 'webhook' : 'reddit',
    keyConfigured: v.keyConfigured === true,
    monitorId: textOrNull(v.monitorId),
    lastOkAt: textOrNull(v.lastOkAt),
    lastError: textOrNull(v.lastError),
    health: parseVendorHealth(v.health),
    healthAt: textOrNull(v.healthAt),
    healthError: textOrNull(v.healthError),
  };
}

/** Whether posts arrive by redditapis.com webhook, so subscriptions matter and polls don't. */
export const vendorFed = (vendor: TrackerVendor | null): boolean => vendor?.pollSource === 'webhook';

/**
 * Enabled subreddits that aren't delivering: ones the vendor refused or is
 * behind on when posts arrive by webhook, ones whose polls fail otherwise.
 */
export function subredditsErroring(subs: readonly TrackerSubreddit[], vendor: TrackerVendor | null): number {
  const on = subs.filter(s => s.enabled);
  return vendorFed(vendor)
    ? on.filter(s => s.vendor_status === 'refused' || feedBehind(vendor, s.name)).length
    : on.filter(s => s.consecutive_errors > 0).length;
}

// The redditapis.com key as the ERP holds it: never the key, only its last four.
export type VendorKeyStatus = {
  configured: boolean;
  last4: string | null;
  trackerSynced: boolean | null;
  unreadable: boolean;
  canStore: boolean;
};
export type VendorKeySaved = { ok: boolean; last4?: string; trackerSynced: boolean; trackerError?: string };

// Mirrors the tracker API's own validation so the form can reject bad input
// before a round-trip.
const SUBREDDIT_NAME_RE = /^[A-Za-z0-9_]{2,30}$/;
export const MIN_POLL_INTERVAL_S = 30;
export const MAX_STALL_ALERT_MIN = 1440;
export const MIN_LLM_MAX_TOKENS = 256;
export const MAX_LLM_MAX_TOKENS = 32_000;
export const MAX_CREDIT_ALERT_USD = 10_000;

/**
 * What a number-setting field holds, or null when the tracker would refuse
 * it. `whole` fields take digits only, so "1e3" and "12.5" are refused.
 */
export function parseNumberSetting(
  raw: string, { min, max, whole }: { min: number; max: number; whole: boolean },
): number | null {
  const text = raw.trim();
  if (!(whole ? /^\d+$/ : /^\d+(\.\d+)?$/).test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

/** Trims, strips a leading r/ or /r/, lowercases; null when invalid. */
export function normalizeSubredditName(input: string): string | null {
  const name = input.trim().replace(/^\/?r\//, '');
  return SUBREDDIT_NAME_RE.test(name) ? name.toLowerCase() : null;
}

export type WorkerStatusFilter = 'all' | 'live' | 'stale' | 'dead';

// `duplicate`: a cross-post of a listing buyers were already alerted to.
export type PostStatus = 'new' | 'rejected' | 'target' | 'notified' | 'failed' | 'duplicate';

// A post the evaluator judged a target, as GET /api/matches returns it.
export type TrackerMatch = {
  redditId: string;
  subreddit: string;
  title: string;
  summary: string | null;
  price: string | null;
  url: string;
  postedAt: string;
  discoveredAt: string;
  notifiedAt: string | null;
  status: PostStatus;
};

// Counts by status of the posts discovered since the `since` asked for (a
// status with no posts is absent). The oldest post still waiting for the
// evaluator and the newest failures ignore the window.
export type TrackerStats = {
  posts: Partial<Record<PostStatus, number>>;
  oldestPending: { reddit_id: string; discovered_at: string } | null;
  failed: Array<{ reddit_id: string; title: string; attempts: number }>;
};

export type StatusProblem = { key: string; vars?: Record<string, string | number> };

/**
 * What is wrong right now, worst first; the strings are named by key. Workers
 * or stats that couldn't be read are said to be unread, never healthy.
 */
export function statusProblems(
  vendor: TrackerVendor | null,
  subs: readonly TrackerSubreddit[],
  workers: { live: number } | null,
  stats: TrackerStats | null,
  now = Date.now(),
): StatusProblem[] {
  const out: StatusProblem[] = [];
  if (!workers || !stats) out.push({ key: 'trkStUnread' });
  if (workers?.live === 0) out.push({ key: 'trkStNoWorkers' });
  const oldest = stats?.oldestPending ? now - Date.parse(stats.oldestPending.discovered_at) : 0;
  if (oldest > STATUS_WAITING_MS) out.push({ key: 'trkStStalled', vars: { n: Math.round(oldest / 60_000) } });
  if (!vendorFed(vendor) || !vendor) return out;

  if (!vendor.keyConfigured) out.push({ key: 'trkStNoKey' });
  else if (!vendor.health && !vendor.healthError) out.push({ key: 'trkStNoReading' });
  const h = vendor.health;
  if (h && vendorStopped(h)) {
    out.push(h.active
      ? { key: 'trkVendorNoDest', vars: { reason: h.destinationDetail ?? h.destination ?? '—' } }
      : { key: 'trkVendorPaused', vars: { reason: h.pausedReason ?? '—' } });
  }
  if (h?.feeds === 'degraded') {
    out.push({ key: 'trkStFeedsBehind', vars: { live: h.feedsLive ?? '—', total: h.feedsExpected ?? '—' } });
  }
  if ((h?.failed24h ?? 0) > 0) out.push({ key: 'trkStFailedN', vars: { n: h!.failed24h! } });
  if (vendor.healthError) out.push({ key: 'trkStHealthError', vars: { error: vendor.healthError } });
  if (vendor.lastError) out.push({ key: 'trkVendorError', vars: { error: vendor.lastError } });
  const refused = subs.filter(s => s.enabled && s.vendor_status === 'refused').map(s => `r/${s.name}`);
  if (refused.length > 0) out.push({ key: 'trkStRefused', vars: { names: refused.join(', ') } });
  return out;
}

/** The tracker's own stall alert starts at an hour too, unless it is changed. */
const STATUS_WAITING_MS = 60 * 60_000;

/**
 * Each loop's share of the window's posts: every post was polled, only
 * targets passed the evaluator, and notified ones went out. Null without stats.
 */
export function funnelCounts(stats: TrackerStats | null): Record<LoopName, number> | null {
  if (!stats) return null;
  const n = (...keys: PostStatus[]) => keys.reduce((sum, k) => sum + (stats.posts[k] ?? 0), 0);
  return {
    poll: n('new', 'rejected', 'target', 'notified', 'failed', 'duplicate'),
    evaluate: n('target', 'notified', 'duplicate'),
    notify: n('notified'),
  };
}

// ─── Prompt versions and trials (GET /api/prompt-stats) ─────────────────────
// A version is the exact model + system prompt a post was judged with. A lead
// is an alert someone reacted to with anything but 👎; a 👎 alone makes it a
// not-lead. Counts cover the posts discovered since the `since` asked for.

export type PromptRole = 'live' | 'candidate' | 'retired';

export type ResponseSchema = 'verdict-first' | 'reasoning-first';

export type AudienceScore = { sent: number; leads: number; notLeads: number; leadRate: number | null };

export type TrialCell = { posts: number; leads: number; notLeads: number };

// The candidate's verdicts against the live prompt's on the same posts.
export type VsLive = { both: TrialCell; liveOnly: TrialCell; candidateOnly: TrialCell; neither: TrialCell };

export type PromptVersionStats = {
  id: number;
  role: PromptRole;
  model: string;
  systemPrompt: string;
  // The same wording under another response schema is another version; the
  // tracker labels every version made before reasoning moved first as such.
  responseSchema: ResponseSchema;
  firstUsedAt: string;
  lastUsedAt: string;
  evaluated: number;
  targets: number;
  targetRate: number | null;
  buyers: AudienceScore;
  dev: AudienceScore;
  vsLive?: VsLive;
};

// A prompt as configured now; its version id is null until it has judged a post.
export type ConfiguredPrompt = { model: string; systemPrompt: string; promptVersionId: number | null };

export type PromptStats = {
  versions: PromptVersionStats[];
  unmatchedReactions: number;
  config: { live: ConfiguredPrompt; candidate: ConfiguredPrompt | null; enabledRules: number };
};

/** Below this many labelled posts a trial's numbers are anecdotes, not evidence. */
export const TRIAL_MIN_LABELLED = 20;

export type TrialSummary = {
  labelled: number;
  unlabelled: number;
  /** Leads only the candidate alerted on. */
  leadsGained: number;
  /** Leads only the live prompt alerted on: what promoting would lose. */
  leadsLost: number;
  /** 👎 alerts only the live prompt sent: junk promoting would drop. */
  junkDropped: number;
  /** 👎 alerts only the candidate sent: junk promoting would add. */
  junkAdded: number;
  enoughData: boolean;
};

/**
 * The trial in the terms the decision is made in. Posts both prompts rejected
 * were never sent anywhere, so they can't be labelled and don't count either way.
 */
export function summarizeTrial(vs: VsLive): TrialSummary {
  const sent = [vs.both, vs.liveOnly, vs.candidateOnly];
  const labelled = sent.reduce((sum, c) => sum + c.leads + c.notLeads, 0);
  const posts = sent.reduce((sum, c) => sum + c.posts, 0);
  return {
    labelled,
    unlabelled: posts - labelled,
    leadsGained: vs.candidateOnly.leads,
    leadsLost: vs.liveOnly.leads,
    junkDropped: vs.liveOnly.notLeads,
    junkAdded: vs.candidateOnly.notLeads,
    enoughData: labelled >= TRIAL_MIN_LABELLED,
  };
}

export const WORKERS_PAGE_SIZE = 15;
// A search loads every worker it could match in one page: the tracker's own
// MAX_LIMIT, far above the fleet's size, so the browser filters the lot.
export const WORKERS_SEARCH_LIMIT = 500;

/** What the workers search box matches: the id, and the role as stored and as shown. */
export function workerHaystack(w: TrackerWorker, roleLabel: string): string {
  return [w.workerId, w.role, roleLabel].join(' ');
}

/**
 * The catalogue entries the evaluator can run on. isModelRef (the tracker
 * checks the same shape) also drops OpenRouter's `~…-latest` aliases: they
 * float to whatever is newest, which would swap the model under an unchanged
 * prompt version and blur its score.
 */
export const EVALUATOR_MODEL = (m: AiModel): boolean => TEXT_JSON_MODEL(m) && isModelRef(m.id);

/**
 * Why the evaluator cannot run on `id`, or null when it can. The shape is all
 * the tracker checks, but a model without strict JSON output answers in prose,
 * every verdict then fails to parse and the tracker stops judging posts, so
 * the id must be one the catalogue lists as an evaluator model. 'loading'
 * while the catalogue is null.
 */
export function evaluatorModelProblem(
  id: string,
  catalogue: readonly AiModel[] | null,
): 'shape' | 'loading' | 'unlisted' | null {
  if (!isModelRef(id)) return 'shape';
  if (!catalogue) return 'loading';
  return catalogue.some(m => m.id === id && EVALUATOR_MODEL(m)) ? null : 'unlisted';
}

// ─── LLM keys (GET /api/llm-keys) ────────────────────────────────────────────
// The tracker calls the providers with the keys the ERP pushed to it, so its
// model pickers go by what the tracker itself reports.

/** Per provider: whether the tracker can call it; absent when it didn't say. */
export type TrackerKeyStatus = Partial<Record<AiProviderId, boolean>>;

/**
 * Reads the tracker's answer defensively. A tracker from before `available`
 * reported only its stored keys, which says nothing about its env, so a
 * provider without a boolean `available` stays unknown.
 */
export function parseTrackerKeys(body: unknown): TrackerKeyStatus {
  const out: TrackerKeyStatus = {};
  const keys = (body as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys)) return out;
  for (const k of keys as unknown[]) {
    if (!k || typeof k !== 'object') continue;
    const { provider, available } = k as { provider?: unknown; available?: unknown };
    if ((AI_PROVIDERS as readonly unknown[]).includes(provider) && typeof available === 'boolean') {
      out[provider as AiProviderId] = available;
    }
  }
  return out;
}

/**
 * The ERP's provider list with `configured` meaning "the tracker can call
 * it". Where the tracker didn't say (unreachable, or too old to report
 * `available`), a key saved here that reached the tracker counts.
 */
export function trackerProviderStatus(
  erp: readonly AiProviderStatus[], tracker: TrackerKeyStatus | null,
): AiProviderStatus[] {
  return erp.map(p => ({
    ...p,
    configured: tracker?.[p.id] ?? (p.source === 'ui' && p.trackerSynced === true && !p.unreadable),
  }));
}

// ─── Analytics (GET /api/analytics) ──────────────────────────────────────────
// Volume, reactions and PM demand over one window. A post is "hot" with
// `hotPms` or more buyers commenting PM, and "missing" when it is a memory
// post that is hot and got no good-catch reaction. Demand figures cover
// `demandRange`: the window shifted back a day, because posts are traced
// once they are a day old.

export type AnalyticsWindow = '24h' | '7d' | '30d';
export const ANALYTICS_WINDOWS: readonly AnalyticsWindow[] = ['24h', '7d', '30d'];

export type TrackerListedPost = {
  redditId: string;
  subreddit: string;
  title: string;
  url: string;
  postedAt: string;
  pmCount: number;
  commentCount: number;
  alerted: boolean;
  reasoning: string | null;
  promptVersionId: number | null;
};

export type TrackerAnalytics = {
  window: AnalyticsWindow;
  generatedAt: string;
  range: { since: string; until: string };
  demandRange: { since: string; until: string };
  hotPms: number;
  volume: {
    posts: number; judged: number; memoryPosts: number; alerts: number;
    duplicates: number; failed: number; alertsPerDay: number;
  };
  feedback: { alerts: number; good: number; bad: number; unreacted: number };
  speed: { medianMinutes: number | null; p90Minutes: number | null };
  demand: {
    posts: number; traced: number; memoryTraced: number; hotMemory: number; caught: number;
    alertedNoReaction: number; notAlerted: number; missing: number;
    avgPmsAlerted: number | null; avgPmsRejected: number | null;
  };
  missing: TrackerListedPost[];
  hotOther: TrackerListedPost[];
  subreddits: Array<{
    name: string; posts: number; memoryPosts: number; alerts: number; good: number;
    traced: number; avgPms: number | null; hotMemory: number; missing: number;
  }>;
  prompts: Array<{
    versionId: number; model: string; role: PromptRole; judged: number; flagged: number;
    good: number; bad: number; hotMemoryJudged: number; hotMemoryFlagged: number;
  }>;
  series: {
    bucket: 'hour' | 'day';
    points: Array<{ until: string; posts: number; alerts: number; good: number; missing: number }>;
  };
  tracer: { workerId: string; expiresAt: string } | null;
};

// ─── Seen (GET /api/seen) ────────────────────────────────────────────────────
// The buyer alerts of the last 24 hours and who read each. Telegram reports
// readers only for messages a user account sent, so a bot-sent alert has no
// readers to show rather than none who read it.

export type SeenAlert = {
  chatId: string;
  messageId: number;
  redditId: string;
  subreddit: string;
  title: string;
  url: string;
  sentAt: string;
  sentAs: 'bot' | 'user';
  readers: Array<{ userId: string; readAt: string }>;
  // People in this alert's chat now.
  members: number;
};

export type SeenPerson = {
  userId: string;
  name: string;
  username: string | null;
  seen: number;
  // Receipt-bearing alerts that went to this person's chats: what seen is out of.
  reachable: number;
  lastReadAt: string | null;
  member: boolean;
};

export type TrackerSeen = {
  generatedAt: string;
  since: string;
  userSenderLive: boolean;
  alerts: SeenAlert[];
  people: SeenPerson[];
};

export const trackerApi = {
  listWorkers: (params: { status: WorkerStatusFilter; limit: number; offset: number }) =>
    api.get<{ workers: TrackerWorker[]; total: number }>(
      `/api/tracker/workers?status=${params.status}&limit=${params.limit}&offset=${params.offset}`,
    ),
  // One COUNT per status: the tracker judges liveness in SQL, and a limit=1
  // page carries the total without shipping the rows.
  workerCounts: () =>
    Promise.all((['live', 'stale', 'dead'] as const).map(status =>
      api.get<{ total: number }>(`/api/tracker/workers?status=${status}&limit=1&offset=0`)
        .then(r => [status, r.total] as const),
    )).then(entries => Object.fromEntries(entries) as Record<'live' | 'stale' | 'dead', number>),
  removeWorker: (workerId: string) =>
    api.delete(`/api/tracker/workers/${encodeURIComponent(workerId)}`),

  listRules: () =>
    api.get<{ rules: TrackerRule[] }>('/api/tracker/rules').then(r => r.rules),

  listMatches: (limit: number) =>
    api.get<{ matches: TrackerMatch[] }>(`/api/tracker/matches?limit=${limit}`).then(r => r.matches),
  stats: (since: Date) =>
    api.get<TrackerStats>(`/api/tracker/stats?since=${encodeURIComponent(since.toISOString())}`),

  // null asks for all time.
  analytics: (window: AnalyticsWindow) =>
    api.get<TrackerAnalytics>(`/api/tracker/analytics?window=${window}`),
  seen: () => api.get<TrackerSeen>('/api/tracker/seen'),
  promptStats: (since: Date | null) =>
    api.get<PromptStats>(
      `/api/tracker/prompt-stats${since ? `?since=${encodeURIComponent(since.toISOString())}` : ''}`,
    ),
  // '' runs the candidate on the live model.
  setCandidate: (input: { prompt: string; model: string }) =>
    api.put<{ candidate: ConfiguredPrompt }>('/api/tracker/prompt-candidate', input).then(r => r.candidate),
  clearCandidate: () => api.delete('/api/tracker/prompt-candidate'),
  promoteCandidate: () =>
    api.post<{ evalPrompt: string; llmModel: string; disabledRules: number[]; promptVersionId: number | null }>(
      '/api/tracker/prompt-candidate/promote', {},
    ),
  // The tracker settings the proxy opens (this and the three numbers below);
  // the rest stay behind it.
  llmKeys: () => api.get<unknown>('/api/tracker/llm-keys').then(parseTrackerKeys),
  setModel: (model: string) =>
    api.put<{ key: string; value: string }>('/api/tracker/settings/llm_model', { value: model }).then(r => r.value),
  // Minutes without a judged post before ops are paged; 0 is off.
  stallAlertMinutes: () =>
    api.get<{ key: string; value: number }>('/api/tracker/settings/eval_stall_alert_min').then(r => r.value),
  setStallAlertMinutes: (minutes: number) =>
    api.put<{ key: string; value: number }>('/api/tracker/settings/eval_stall_alert_min', { value: minutes })
      .then(r => r.value),
  // The cap on one verdict's output tokens.
  maxTokens: () =>
    api.get<{ key: string; value: number }>('/api/tracker/settings/llm_max_tokens').then(r => r.value),
  setMaxTokens: (tokens: number) =>
    api.put<{ key: string; value: number }>('/api/tracker/settings/llm_max_tokens', { value: tokens })
      .then(r => r.value),
  // Dollars of OpenRouter credit under which ops are paged; 0 is off.
  creditAlertUsd: () =>
    api.get<{ key: string; value: number }>('/api/tracker/settings/llm_credit_alert_usd').then(r => r.value),
  setCreditAlertUsd: (usd: number) =>
    api.put<{ key: string; value: number }>('/api/tracker/settings/llm_credit_alert_usd', { value: usd })
      .then(r => r.value),

  listSubreddits: () =>
    api.get<{ subreddits: TrackerSubreddit[]; vendor?: unknown }>('/api/tracker/subreddits')
      .then(r => ({ subreddits: r.subreddits, vendor: parseVendor(r.vendor) })),
  // Asks the tracker to reconcile its vendor monitor on its next pass.
  syncVendor: () => api.post<{ requested: boolean }>('/api/tracker/subreddits/vendor-sync', {}),
  vendorKey: () => api.get<VendorKeyStatus>('/api/tracker/secrets/redditapis_key'),
  setVendorKey: (value: string) =>
    api.put<VendorKeySaved>('/api/tracker/secrets/redditapis_key', { value }),
  removeVendorKey: () => api.delete<{ ok: boolean }>('/api/tracker/secrets/redditapis_key'),
  resyncVendorKey: () => api.post<VendorKeySaved>('/api/tracker/secrets/redditapis_key/sync', {}),
  addSubreddit: (input: { name: string; pollIntervalSeconds?: number }) =>
    api.post<{ subreddit: TrackerSubreddit }>('/api/tracker/subreddits', input).then(r => r.subreddit),
  updateSubreddit: (name: string, patch: { enabled?: boolean; pollIntervalSeconds?: number }) =>
    api.patch<{ subreddit: TrackerSubreddit }>(
      `/api/tracker/subreddits/${encodeURIComponent(name)}`, patch,
    ).then(r => r.subreddit),
  deleteSubreddit: (name: string) =>
    api.delete(`/api/tracker/subreddits/${encodeURIComponent(name)}`),
};
