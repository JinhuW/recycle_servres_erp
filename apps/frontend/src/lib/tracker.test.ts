import { describe, it, expect } from 'vitest';
import {
  EVALUATOR_MODEL, evaluatorModelProblem, funnelCounts, parseNumberSetting, parseTrackerKeys, parseVendor,
  subredditsErroring, summarizeTrial, trackerProviderStatus,
  TRIAL_MIN_LABELLED, feedBehind, statusProblems, vendorFed, vendorStopped, workerHaystack, type TrackerSubreddit, type TrackerWorker, type VsLive,
} from './tracker';
import type { AiProviderStatus } from './aiModels';

const cell = (posts: number, leads = 0, notLeads = 0) => ({ posts, leads, notLeads });

describe('summarizeTrial', () => {
  it('reads each cell as what promoting the candidate would gain, lose or drop', () => {
    const vs: VsLive = {
      both: cell(10, 4, 1),
      liveOnly: cell(8, 1, 5),
      candidateOnly: cell(3, 2, 0),
      neither: cell(250),
    };

    expect(summarizeTrial(vs)).toEqual({
      labelled: 13,
      unlabelled: 8,
      leadsGained: 2,
      leadsLost: 1,
      junkDropped: 5,
      junkAdded: 0,
      enoughData: false,
    });
  });

  it('leaves posts neither prompt flagged out, since nobody could react to them', () => {
    const vs: VsLive = { both: cell(0), liveOnly: cell(0), candidateOnly: cell(0), neither: cell(900) };

    expect(summarizeTrial(vs)).toMatchObject({ labelled: 0, unlabelled: 0 });
  });

  it(`calls the trial only once ${TRIAL_MIN_LABELLED} posts are labelled`, () => {
    const at = (leads: number): VsLive => ({
      both: cell(leads, leads), liveOnly: cell(0), candidateOnly: cell(0), neither: cell(0),
    });

    expect(summarizeTrial(at(TRIAL_MIN_LABELLED - 1)).enoughData).toBe(false);
    expect(summarizeTrial(at(TRIAL_MIN_LABELLED)).enoughData).toBe(true);
  });
});

describe('EVALUATOR_MODEL', () => {
  const entry = (id: string, structuredOutputs = true) => ({
    id, provider: 'openrouter' as const, name: id, contextLength: 128000, promptPerM: 0.15, completionPerM: 0.6,
    structuredOutputs, inputModalities: ['text'], outputModalities: ['text'],
  });

  it('offers pinned structured-output models and drops floating aliases', () => {
    expect(EVALUATOR_MODEL(entry('anthropic/claude-haiku-5.5'))).toBe(true);
    expect(EVALUATOR_MODEL(entry('openai/gpt-4o-mini:batch'))).toBe(true);
    expect(EVALUATOR_MODEL(entry('~anthropic/claude-haiku-latest'))).toBe(false);
    expect(EVALUATOR_MODEL(entry('openrouter/auto', false))).toBe(false);
    expect(EVALUATOR_MODEL({ ...entry('anthropic:claude-sonnet-5-5'), provider: 'anthropic' })).toBe(true);
  });

  it('accepts only an id the catalogue lists as an evaluator model', () => {
    const catalogue = [entry('openai/gpt-4o-mini'), entry('meta-llama/llama-3-8b-instruct', false)];
    expect(evaluatorModelProblem('openai/gpt-4o-mini', catalogue)).toBeNull();
    expect(evaluatorModelProblem('meta-llama/llama-3-8b-instruct', catalogue)).toBe('unlisted');
    expect(evaluatorModelProblem('vendor/not-in-catalogue', catalogue)).toBe('unlisted');
    expect(evaluatorModelProblem('openai/gpt-4o-mini', null)).toBe('loading');
    expect(evaluatorModelProblem('gpt-4o-mini', catalogue)).toBe('shape');
    expect(evaluatorModelProblem('anthropic:claude/x', catalogue)).toBe('shape');
    expect(evaluatorModelProblem('anthropic:claude-sonnet-5-5', catalogue)).toBe('unlisted');
  });
});

describe('funnelCounts', () => {
  it('reads the window as one cohort: everything polled, then what passed each stage', () => {
    const stats = {
      posts: { new: 4, rejected: 30, target: 2, notified: 5, failed: 1 },
      oldestPending: null,
      failed: [],
    };

    expect(funnelCounts(stats)).toEqual({ poll: 42, evaluate: 7, notify: 5 });
  });

  it('counts a held-back cross-post as judged a target but never sent', () => {
    expect(funnelCounts({ posts: { rejected: 10, notified: 2, duplicate: 1 }, oldestPending: null, failed: [] }))
      .toEqual({ poll: 13, evaluate: 3, notify: 2 });
  });

  it('counts a status with no posts as zero, and no stats as nothing', () => {
    expect(funnelCounts({ posts: { notified: 3 }, oldestPending: null, failed: [] }))
      .toEqual({ poll: 3, evaluate: 3, notify: 3 });
    expect(funnelCounts(null)).toBeNull();
  });
});

describe('workerHaystack', () => {
  const worker: TrackerWorker = {
    workerId: 'oci-7f3a', role: 'api', startedAt: '', lastHeartbeatAt: '', secondsSinceHeartbeat: 0, loops: {},
  };

  it('matches on the id, the raw role and the label the table shows', () => {
    expect(workerHaystack(worker, 'API 服务')).toBe('oci-7f3a api API 服务');
  });
});

describe("the tracker's own key status", () => {
  it('reads `available` per provider, whatever the source', () => {
    expect(parseTrackerKeys({ keys: [
      // `source: 'env'` comes from a tracker deployed before keys became UI-only.
      { provider: 'openrouter', configured: false, last4: null, available: true, source: 'env' },
      { provider: 'anthropic', configured: true, last4: 'ab12', available: true, source: 'stored' },
      { provider: 'openai', configured: false, last4: null, available: false, source: null },
    ] })).toEqual({ openrouter: true, anthropic: true, openai: false });
  });

  it('treats an older answer, without `available`, and anything malformed as unknown', () => {
    expect(parseTrackerKeys({ keys: [{ provider: 'anthropic', configured: true, last4: 'ab12' }] })).toEqual({});
    expect(parseTrackerKeys({ keys: [{ provider: 'gemini', available: true }, null, 'x'] })).toEqual({});
    expect(parseTrackerKeys(null)).toEqual({});
    expect(parseTrackerKeys({ keys: 'nope' })).toEqual({});
  });

  const erp = (over: Partial<AiProviderStatus> & Pick<AiProviderStatus, 'id'>): AiProviderStatus => ({
    label: over.id, configured: true, source: null, last4: null, trackerSynced: null, ...over,
  });
  const list = [
    erp({ id: 'openrouter', source: null }),
    erp({ id: 'anthropic', source: 'ui', trackerSynced: true }),
    erp({ id: 'openai', source: 'ui', trackerSynced: false }),
  ];

  it("enables a provider by the tracker's word when it gave one", () => {
    expect(trackerProviderStatus(list, { openrouter: true, anthropic: false }).map(p => p.configured))
      .toEqual([true, false, false]);
  });

  it('falls back to a key saved here that reached the tracker', () => {
    expect(trackerProviderStatus(list, null).map(p => p.configured)).toEqual([false, true, false]);
    expect(trackerProviderStatus([erp({ id: 'anthropic', source: 'ui', trackerSynced: true, unreadable: true })], {})
      .map(p => p.configured)).toEqual([false]);
  });
});

describe('parseNumberSetting', () => {
  const tokens = { min: 256, max: 32_000, whole: true };
  const dollars = { min: 0, max: 10_000, whole: false };

  it('takes only digits for a whole-number setting, within its range', () => {
    expect(parseNumberSetting(' 4096 ', tokens)).toBe(4096);
    expect(parseNumberSetting('255', tokens)).toBeNull();
    expect(parseNumberSetting('32001', tokens)).toBeNull();
    expect(parseNumberSetting('1e3', tokens)).toBeNull();
    expect(parseNumberSetting('512.5', tokens)).toBeNull();
    expect(parseNumberSetting('', tokens)).toBeNull();
  });

  it('takes a decimal amount, and 0 for off', () => {
    expect(parseNumberSetting('2.5', dollars)).toBe(2.5);
    expect(parseNumberSetting('0', dollars)).toBe(0);
    expect(parseNumberSetting('-1', dollars)).toBeNull();
    expect(parseNumberSetting('10000.01', dollars)).toBeNull();
    expect(parseNumberSetting('.5', dollars)).toBeNull();
  });
});

describe('the vendor subscription', () => {
  const sub = (over: Partial<TrackerSubreddit>): TrackerSubreddit => ({
    name: 'homelabsales', enabled: true, poll_interval_seconds: 90, next_poll_at: null, last_polled_at: null,
    last_status: 'ok', consecutive_errors: 0, claimed_by: null, ...over,
  });

  it('reads no vendor from a tracker older than the sync', () => {
    expect(parseVendor(undefined)).toBeNull();
    expect(parseVendor('webhook')).toBeNull();
  });

  it('reads anything but webhook as polling, and blanks as null', () => {
    expect(parseVendor({ pollSource: 'webhook', keyConfigured: true, monitorId: 'm1', lastOkAt: '2026-11-29T10:00:00Z', lastError: '' }))
      .toEqual({ pollSource: 'webhook', keyConfigured: true, monitorId: 'm1', lastOkAt: '2026-11-29T10:00:00Z', lastError: null, health: null, healthAt: null, healthError: null });
    expect(parseVendor({ pollSource: 'rss' })).toEqual({
      pollSource: 'reddit', keyConfigured: false, monitorId: null, lastOkAt: null, lastError: null,
      health: null, healthAt: null, healthError: null,
    });
  });

  it('reads the monitor health, and counts a feed the vendor is behind on as erroring', () => {
    const vendor = parseVendor({
      pollSource: 'webhook', healthAt: '2026-12-20T02:26:00Z',
      health: { active: true, destination: 'ok', failed24h: 0, feeds: 'degraded', feedsBehind: [{ subreddit: 'HomeLab', state: 'stalled' }] },
    })!;
    expect(vendor.health).toMatchObject({ active: true, failed24h: 0, delivered24h: null });
    expect(vendorStopped(vendor.health!)).toBe(false);
    expect(vendorStopped({ ...vendor.health!, destination: 'no_live_webhook' })).toBe(true);
    expect(vendorStopped({ ...vendor.health!, active: false })).toBe(true);
    expect(feedBehind(vendor, 'homelab')?.state).toBe('stalled');
    expect(subredditsErroring([sub({ name: 'homelab', vendor_status: 'synced' })], vendor)).toBe(1);
    expect(parseVendor({ pollSource: 'webhook', health: { failed24h: 3 } })!.health).toBeNull();
  });

  it('lists what is wrong, and nothing on a healthy tracker', () => {
    const now = Date.parse('2026-12-20T03:00:00Z');
    const stats = { posts: {}, oldestPending: null, failed: [] };
    const healthy = { active: true, destination: 'ok', failed24h: 0, feeds: 'live', feedsLive: 1, feedsExpected: 1 };
    const keys = (vendor: object, over: { live?: number; subs?: TrackerSubreddit[]; waitingSince?: string } = {}) =>
      statusProblems(
        parseVendor({ pollSource: 'webhook', keyConfigured: true, health: healthy, ...vendor }),
        over.subs ?? [], { live: over.live ?? 1 },
        over.waitingSince ? { ...stats, oldestPending: { reddit_id: 't3_a', discovered_at: over.waitingSince } } : stats, now,
      ).map(p => p.key);

    expect(keys({})).toEqual([]);
    expect(keys({ keyConfigured: false, health: null })).toEqual(['trkStNoKey']);
    expect(keys({ health: null })).toEqual(['trkStNoReading']);
    expect(keys({ health: { ...healthy, active: false } })).toEqual(['trkVendorPaused']);
    expect(keys({ health: { ...healthy, feeds: 'degraded', failed24h: 2 }, healthError: 'HTTP 500' }))
      .toEqual(['trkStFeedsBehind', 'trkStFailedN', 'trkStHealthError']);
    expect(keys({}, { live: 0, waitingSince: '2026-12-20T01:30:00Z' })).toEqual(['trkStNoWorkers', 'trkStStalled']);
    expect(keys({}, { waitingSince: '2026-12-20T02:30:00Z' })).toEqual([]);
    expect(keys({}, { subs: [sub({ name: 'a', vendor_status: 'refused' })] })).toEqual(['trkStRefused']);
    // The monitor doesn't matter while the tracker polls Reddit itself.
    expect(keys({ pollSource: 'reddit', keyConfigured: false, health: null })).toEqual([]);
    expect(statusProblems(null, [], null, stats, now).map(p => p.key)).toEqual(['trkStUnread']);
  });

  it('counts refused subscriptions by webhook and failing polls otherwise, enabled only', () => {
    const subs = [
      sub({ name: 'a', vendor_status: 'refused' }),
      sub({ name: 'b', vendor_status: 'synced', consecutive_errors: 4 }),
      sub({ name: 'c', enabled: false, vendor_status: 'refused', consecutive_errors: 2 }),
    ];
    const webhook = parseVendor({ pollSource: 'webhook' });
    expect(vendorFed(webhook)).toBe(true);
    expect(subredditsErroring(subs, webhook)).toBe(1);
    expect(subredditsErroring(subs, parseVendor({ pollSource: 'reddit' }))).toBe(1);
    expect(subredditsErroring(subs, null)).toBe(1);
    expect(subredditsErroring([subs[0]!], null)).toBe(0);
  });
});
