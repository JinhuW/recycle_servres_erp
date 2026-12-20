import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { Modal } from '../../components/Modal';
import { useAiModels } from '../../components/ModelPicker';
import { ProviderModelSelect, useTrackerAiProviders } from '../../components/ProviderModelSelect';
import { Skeleton } from '../../components/Skeleton';
import { ViewOnlyNote } from '../../components/ViewOnlyNote';
import { useMayWork } from '../../lib/access';
import { modelShapeHintKey } from '../../lib/aiModels';
import { ApiError } from '../../lib/api';
import { handleFetchError } from '../../lib/errorToast';
import { matchesTerms, queryTerms } from '../../lib/fleetView';
import { relTime } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { hrefFor, onLinkClick, useRoute } from '../../lib/route';
import {
  EVALUATOR_MODEL,
  evaluatorModelProblem,
  funnelCounts,
  MAX_CREDIT_ALERT_USD,
  MAX_LLM_MAX_TOKENS,
  MAX_STALL_ALERT_MIN,
  MIN_LLM_MAX_TOKENS,
  MIN_POLL_INTERVAL_S,
  normalizeSubredditName,
  parseNumberSetting,
  subredditsErroring,
  trackerApi,
  vendorFed,
  vendorStopped,
  feedBehind,
  workerHaystack,
  WORKERS_PAGE_SIZE,
  WORKERS_SEARCH_LIMIT,
  type LoopName,
  type PostStatus,
  type ConfiguredPrompt,
  type TrackerMatch,
  type TrackerRule,
  type TrackerStats,
  type TrackerSubreddit,
  type TrackerVendor,
  type TrackerWorker,
  type VendorFeedBehind,
  type VendorKeyStatus,
  type VendorStatus,
  type TrackerWorkerRole,
} from '../../lib/tracker';
import { liveness, type Liveness } from '../../lib/workerLiveness';
import { Hi } from './FleetAccounts';
import { ConfirmDialog } from './settings/dialogs';
import { Toggle } from './settings/_shared';
import { AnalyticsCard } from './TrackerAnalytics';
import { PromptsCard } from './TrackerPrompts';
import { SeenCard } from './TrackerSeen';
import '../../styles/facebookPool.css';

// ─── Monitors ▸ Reddit ────────────────────────────────────────────────────────
const REFRESH_MS = 30_000;
const MATCHES_SHOWN = 30;
const STATS_WINDOW_MS = 24 * 3600_000;
// How long after "Sync now" the list is read again: the tracker's sync loop
// wakes once a minute, and a pass over a dozen subreddits takes seconds.
const VENDOR_RELOAD_MS = 75_000;
const VENDOR_PENDING_RELOAD_MS = 15_000;
const VENDOR_STATUS_KEY: Record<VendorStatus, string> = {
  synced: 'trkSubSynced', pending: 'trkSubPending', refused: 'trkSubRefused',
};

const LIVENESS: readonly Liveness[] = ['live', 'stale', 'dead'];
const LIVENESS_KEY: Record<Liveness, string> = { live: 'trkLive', stale: 'trkStale', dead: 'trkDead' };
// The Facebook page's status palette: a dead worker wears its offline colour.
const LIVENESS_CLASS: Record<Liveness, string> = { live: 'ff-live', stale: 'ff-stale', dead: 'ff-offline' };

const LOOPS: readonly LoopName[] = ['poll', 'evaluate', 'notify'];
const ROLE_KEY: Record<TrackerWorkerRole, string> = { api: 'trkRoleApi', worker: 'trkRoleWorker' };

// Matches and stats are only decoration on this page: without them their
// parts read "—", never an error dialog.
type Unavailable = 'unavailable';

type Props = { showToast?: (msg: string, kind?: 'success' | 'error') => void };

export function DesktopTracker({ showToast }: Props) {
  const { t, locale } = useT();
  const mayWork = useMayWork('tracker.view');
  const { path } = useRoute();
  const promptsOpen = path === '/tracker/prompts';
  const workflowOpen = path === '/tracker/workflow';
  const analyticsOpen = path === '/tracker/analytics';
  const seenOpen = path === '/tracker/seen';
  const fleetOpen = !promptsOpen && !workflowOpen && !analyticsOpen && !seenOpen;

  const [rules, setRules] = useState<TrackerRule[] | null>(null);
  const [subs, setSubs] = useState<TrackerSubreddit[] | null>(null);
  // Null too for a tracker older than the vendor sync.
  const [vendor, setVendor] = useState<TrackerVendor | null>(null);
  const [counts, setCounts] = useState<Record<Liveness, number> | Unavailable | null>(null);
  const [matches, setMatches] = useState<TrackerMatch[] | Unavailable | null>(null);
  const [stats, setStats] = useState<TrackerStats | Unavailable | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);
  // Both live here, not in the table, so switching tabs keeps them.
  const [filter, setFilter] = useState<Liveness | 'all'>('all');
  const [query, setQuery] = useState('');

  const [live, setLive] = useState<ConfiguredPrompt | null>(null);

  const [modelDialog, setModelDialog] = useState(false);
  // Each is null until read, and stays null while a tracker too old to know
  // the setting answers 400.
  const [stallMin, setStallMin] = useState<number | null>(null);
  const [maxTokens, setMaxTokens] = useState<number | null>(null);
  const [creditUsd, setCreditUsd] = useState<number | null>(null);
  const [numberDialog, setNumberDialog] = useState<NumberSettingName | null>(null);
  const [deletingSub, setDeletingSub] = useState<TrackerSubreddit | null>(null);
  const [vendorKeyDialog, setVendorKeyDialog] = useState(false);

  const fail = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 501) {
      setNotConfigured(true);
      return;
    }
    handleFetchError(err);
  }, []);

  // The live model and prompt only arrive inside prompt-stats; the window
  // keeps that read cheap, and `config` does not depend on it.
  const loadLivePrompt = useCallback(() =>
    trackerApi.promptStats(new Date(Date.now() - STATS_WINDOW_MS)).then(s => setLive(s.config.live)),
  []);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const loadSubs = useCallback(() => {
    trackerApi.listSubreddits().then(r => {
      if (!mounted.current) return;
      setSubs(r.subreddits);
      setVendor(r.vendor);
    }).catch(err => { if (mounted.current) fail(err); });
  }, [fail]);

  useEffect(() => {
    let alive = true;
    trackerApi.listRules().then(r => { if (alive) setRules(r); }).catch(err => { if (alive) fail(err); });
    loadSubs();
    loadLivePrompt().catch(err => { if (alive) fail(err); });
    // The tracker's settings are a manager's read.
    if (mayWork) {
      trackerApi.stallAlertMinutes().then(m => { if (alive) setStallMin(m); }).catch(() => {});
      trackerApi.maxTokens().then(n => { if (alive && typeof n === 'number') setMaxTokens(n); }).catch(() => {});
      trackerApi.creditAlertUsd().then(n => { if (alive && typeof n === 'number') setCreditUsd(n); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [fail, loadLivePrompt, loadSubs, mayWork]);

  const loadLive = useCallback(() => {
    // A failed refresh keeps the last counts; a first one that fails reads "—".
    trackerApi.workerCounts().then(setCounts).catch(err => {
      setCounts(c => c ?? 'unavailable');
      fail(err);
    });
    trackerApi.listMatches(MATCHES_SHOWN).then(setMatches).catch(() => setMatches('unavailable'));
    trackerApi.stats(new Date(Date.now() - STATS_WINDOW_MS)).then(setStats).catch(() => setStats('unavailable'));
  }, [fail]);

  // Fleet and Workflow share the live post counts. A backgrounded tab polls
  // nothing and catches up the moment it's back.
  useEffect(() => {
    if (promptsOpen || analyticsOpen || seenOpen) return;
    loadLive();
    const refresh = () => { if (!document.hidden) loadLive(); };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [loadLive, promptsOpen, analyticsOpen, seenOpen]);

  const head = (
    <div className="page-head"><div><div className="page-sub">{t('nav_monitors')} / {t('nav_tracker')}</div>
      <h1 className="page-title">{promptsOpen ? t('trkPromptsTitle') : workflowOpen ? t('trkWorkflowTitle') : analyticsOpen ? t('trkAnalyticsTitle') : seenOpen ? t('trkSeenTitle') : t('trkTitle')}</h1>
      <ViewOnlyNote access="tracker.view" /></div></div>
  );
  const tabs = (
    <nav className="tabs fp-view-tabs" aria-label={t('trkViews')}>
      <a className={`tab ${fleetOpen ? 'active' : ''}`} href={hrefFor('/tracker')} onClick={onLinkClick('/tracker')}
        aria-current={fleetOpen ? 'page' : undefined}><Icon name="globe" size={14} />{t('fpFleet')}</a>
      <a className={`tab ${workflowOpen ? 'active' : ''}`} href={hrefFor('/tracker/workflow')} onClick={onLinkClick('/tracker/workflow')}
        aria-current={workflowOpen ? 'page' : undefined}><Icon name="arrow" size={14} />{t('trkTabWorkflow')}</a>
      <a className={`tab ${promptsOpen ? 'active' : ''}`} href={hrefFor('/tracker/prompts')} onClick={onLinkClick('/tracker/prompts')}
        aria-current={promptsOpen ? 'page' : undefined}><Icon name="sparkles" size={14} />{t('trkTabPrompts')}</a>
      <a className={`tab ${analyticsOpen ? 'active' : ''}`} href={hrefFor('/tracker/analytics')} onClick={onLinkClick('/tracker/analytics')}
        aria-current={analyticsOpen ? 'page' : undefined}><Icon name="analytics" size={14} />{t('trkTabAnalytics')}</a>
      <a className={`tab ${seenOpen ? 'active' : ''}`} href={hrefFor('/tracker/seen')} onClick={onLinkClick('/tracker/seen')}
        aria-current={seenOpen ? 'page' : undefined}><Icon name="eye" size={14} />{t('trkTabSeen')}</a>
    </nav>
  );

  if (notConfigured) {
    return (
      <>
        {head}
        {tabs}
        <div className="card">
          <div className="card-body" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', color: 'var(--fg-muted)' }}>
            <Icon name="info" size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <span style={{ maxWidth: '65ch' }}>{t('trkNotConfigured')}</span>
          </div>
        </div>
      </>
    );
  }

  // Undefined while stats load, null when the tracker can't count posts.
  const funnel = stats === null ? undefined : funnelCounts(stats === 'unavailable' ? null : stats);
  // Undefined while the counts load, null when they couldn't be read.
  const fleetSize = counts === null ? undefined
    : counts === 'unavailable' ? null
    : counts.live + counts.stale + counts.dead;

  // Head and tabs sit outside .fp-pool, as on the Facebook page.
  return (
    <>
      {head}
      {tabs}
      <div className="fp-pool">
        {promptsOpen ? (
          <PromptsCard locale={locale} onError={fail} showToast={showToast}
            onPromoted={() => {
              // Promote rewrites the live model along with the prompt.
              trackerApi.listRules().then(setRules).catch(fail);
              loadLivePrompt().catch(fail);
            }} />
        ) : analyticsOpen ? (
          <AnalyticsCard locale={locale} />
        ) : seenOpen ? (
          <SeenCard locale={locale} />
        ) : workflowOpen ? (
          <FlowCard stats={stats} subs={subs} vendor={vendor} rules={rules} live={live} locale={locale}
            onSubsChanged={setSubs} onDeleteSub={setDeletingSub} onReloadSubs={loadSubs}
            onSetVendorKey={() => setVendorKeyDialog(true)}
            onEditModel={() => setModelDialog(true)}
            stallMin={stallMin} maxTokens={maxTokens} creditUsd={creditUsd} onEditNumber={setNumberDialog}
            onError={fail} showToast={showToast} />
        ) : <>
          <WorkerLegend counts={counts} filter={filter} onFilter={setFilter} />
          <div className="fp-split ff-split">
            <WorkersCard filter={filter} query={query} onQuery={setQuery}
              onClear={() => { setFilter('all'); setQuery(''); }}
              fleetSize={fleetSize} funnel={funnel} subs={subs} rules={rules}
              locale={locale} onError={fail} showToast={showToast} onRemoved={loadLive} />
            <MatchesAside matches={matches} locale={locale} />
          </div>
        </>}
      </div>

      {modelDialog && live !== null && (
        <ModelModal
          model={live.model}
          onClose={() => setModelDialog(false)}
          onSaved={saved => {
            setLive(l => l && { ...l, model: saved });
            setModelDialog(false);
            showToast?.(t('trkModelSaved'));
          }}
          onError={fail}
        />
      )}

      {numberDialog === 'stall' && stallMin !== null && (
        <NumberSettingModal
          title={t('trkEditStall')} label={t('trkStallLabel')} help={t('trkStallHelp')}
          invalidText={t('trkStallInvalid')}
          value={stallMin} min={0} max={MAX_STALL_ALERT_MIN} step={1}
          onSave={trackerApi.setStallAlertMinutes}
          onClose={() => setNumberDialog(null)}
          onSaved={saved => {
            setStallMin(saved);
            setNumberDialog(null);
            showToast?.(t('trkStallSaved'));
          }}
          onError={fail}
        />
      )}

      {numberDialog === 'tokens' && maxTokens !== null && (
        <NumberSettingModal
          title={t('trkEditMaxTokens')} label={t('trkMaxTokensLabel')} help={t('trkMaxTokensHelp')}
          invalidText={t('trkMaxTokensInvalid')}
          value={maxTokens} min={MIN_LLM_MAX_TOKENS} max={MAX_LLM_MAX_TOKENS} step={1}
          onSave={trackerApi.setMaxTokens}
          onClose={() => setNumberDialog(null)}
          onSaved={saved => {
            setMaxTokens(saved);
            setNumberDialog(null);
            showToast?.(t('trkMaxTokensSaved'));
          }}
          onError={fail}
        />
      )}

      {numberDialog === 'credit' && creditUsd !== null && (
        <NumberSettingModal
          title={t('trkEditCredit')} label={t('trkCreditLabel')} help={t('trkCreditHelp')}
          invalidText={t('trkCreditInvalid')}
          value={creditUsd} min={0} max={MAX_CREDIT_ALERT_USD} step={0.5}
          onSave={trackerApi.setCreditAlertUsd}
          onClose={() => setNumberDialog(null)}
          onSaved={saved => {
            setCreditUsd(saved);
            setNumberDialog(null);
            showToast?.(t('trkCreditSaved'));
          }}
          onError={fail}
        />
      )}

      {vendorKeyDialog && <VendorKeyModal onClose={() => setVendorKeyDialog(false)} onChanged={loadSubs} />}

      {deletingSub && (
        <ConfirmDialog
          title={t('trkDeleteSub')}
          message={t('trkDeleteSubMsg', { name: deletingSub.name })}
          confirmLabel={t('trkDeleteSub')}
          danger
          onCancel={() => setDeletingSub(null)}
          onConfirm={() => {
            trackerApi.deleteSubreddit(deletingSub.name)
              .then(() => {
                setSubs(ss => (ss ?? []).filter(s => s.name !== deletingSub.name));
                showToast?.(t('trkSubRemoved'));
              })
              .catch(fail)
              .finally(() => setDeletingSub(null));
          }}
        />
      )}
    </>
  );
}

function WorkerLegend({ counts, filter, onFilter }: {
  counts: Record<Liveness, number> | Unavailable | null;
  filter: Liveness | 'all';
  onFilter: (f: Liveness | 'all') => void;
}) {
  const { t } = useT();
  return (
    <div className="fp-legend" role="group" aria-label={t('trkLegend')}>
      {LIVENESS.map(s => (
        <button key={s} type="button" className={`fp-legend-item ${LIVENESS_CLASS[s]}`} aria-pressed={filter === s}
          onClick={() => onFilter(filter === s ? 'all' : s)}>
          <i className="fp-dot" />
          <span>{t(LIVENESS_KEY[s])}</span>
          <b>{counts === 'unavailable' ? '—' : counts ? counts[s] : <Skeleton width={14} height={13} radius={4} />}</b>
        </button>
      ))}
    </div>
  );
}

function StatusChip({ state }: { state: Liveness }) {
  const { t } = useT();
  return <span className={`fp-chip ${LIVENESS_CLASS[state]}`}><i className="fp-dot" />{t(LIVENESS_KEY[state])}</span>;
}

const SKELETON_ROWS = [0, 1, 2, 3, 4, 5];

function WorkersCard({ filter, query, onQuery, onClear, fleetSize, funnel, subs, rules, locale, onError, showToast, onRemoved }: {
  filter: Liveness | 'all';
  query: string;
  onQuery: (q: string) => void;
  onClear: () => void;
  fleetSize: number | null | undefined;
  funnel: Record<LoopName, number> | null | undefined;
  subs: TrackerSubreddit[] | null;
  rules: TrackerRule[] | null;
  locale: string;
  onError: (err: unknown) => void;
  showToast?: (msg: string, kind?: 'success' | 'error') => void;
  onRemoved: () => void;
}) {
  const { t } = useT();
  const mayWork = useMayWork('tracker.view');
  const [workers, setWorkers] = useState<TrackerWorker[] | null>(null);
  const [total, setTotal] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  // The limit the list on screen was loaded with: a search filters a full
  // load, and until one lands it can't say a worker isn't there.
  const [loadedLimit, setLoadedLimit] = useState(0);
  // Latest wins: each reload outdates whatever is still in flight, so a late
  // response — a page appended by scrolling included — never lands on top.
  const seqRef = useRef(0);
  const appendingRef = useRef(false);
  const loadedRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const terms = queryTerms(query);
  const searching = terms.length > 0;

  loadedRef.current = workers?.length ?? 0;

  const load = useCallback((limit: number) => {
    const seq = ++seqRef.current;
    appendingRef.current = false;
    trackerApi.listWorkers({ status: filter, limit, offset: 0 })
      .then(page => {
        if (seq !== seqRef.current) return;
        setTotal(page.total);
        setNow(Date.now());
        setWorkers(page.workers);
        setLoadedLimit(limit);
      })
      .catch(err => { if (seq === seqRef.current) onError(err); });
  }, [filter, onError]);

  const append = useCallback(() => {
    if (appendingRef.current) return;
    appendingRef.current = true;
    const seq = seqRef.current;
    trackerApi.listWorkers({ status: filter, limit: WORKERS_PAGE_SIZE, offset: loadedRef.current })
      .then(page => {
        if (seq !== seqRef.current) return;
        setTotal(page.total);
        setNow(Date.now());
        setWorkers(prev => [...(prev ?? []), ...page.workers]);
      })
      .catch(err => { if (seq === seqRef.current) onError(err); })
      .finally(() => { if (seq === seqRef.current) appendingRef.current = false; });
  }, [filter, onError]);

  // A new filter starts over from a blank table.
  useEffect(() => {
    setWorkers(null);
    setTotal(0);
    setLoadedLimit(0);
  }, [filter]);

  // A search loads every worker the filter allows, once, as it starts; the
  // keys typed after that only filter here. Clearing it starts over at the
  // first page.
  useEffect(() => {
    load(searching ? WORKERS_SEARCH_LIMIT : WORKERS_PAGE_SIZE);
  }, [load, searching]);

  // Liveness is time-derived, so the loaded window refetches on a timer —
  // as one request covering everything currently on screen, not per page.
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) load(searching ? WORKERS_SEARCH_LIMIT : Math.max(loadedRef.current, WORKERS_PAGE_SIZE));
    };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load, searching]);

  // Infinite scroll: when the sentinel under the table becomes visible and
  // more rows exist, append the next page. The observer is rebuilt after
  // every load, so a sentinel still in view asks again.
  const loaded = workers?.length ?? 0;
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || searching) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting) && loadedRef.current < total) append();
    }, { rootMargin: '200px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [append, total, searching, loaded]);

  const shown = workers && searching
    ? workers.filter(w => matchesTerms(workerHaystack(w, t(ROLE_KEY[w.role])), terms))
    : workers;
  const pending = searching && loadedLimit < WORKERS_SEARCH_LIMIT && (workers?.length ?? 0) < total;
  const watched = subs?.filter(s => s.enabled).length;
  const active = rules?.filter(r => r.enabled).length;
  // A key per count; t() reads its singular for a count of one.
  const summary = watched === undefined || active === undefined || fleetSize === undefined || funnel === undefined
    ? null
    : [
        t('trkSumWorkers', { n: fleetSize ?? '—' }),
        ...(funnel ? [
          t('trkSumPosts', { n: funnel.poll }),
          t('trkSumAlerts', { n: funnel.notify }),
        ] : []),
        t('trkSumSubs', { n: watched }),
        t('trkSumRules', { n: active }),
      ].join(' · ');

  return (
    <section className="card fp-accounts ff-workers" aria-label={t('trkWorkers')}>
      <div className="fp-toolbar">
        <label className="toolbar-search">
          <Icon name="search" size={14} />
          <input className="input" type="search" value={query} autoComplete="off"
            placeholder={t('trkSearchWorkers')} aria-label={t('trkSearchWorkers')}
            onChange={e => onQuery(e.target.value)} />
        </label>
        {(filter !== 'all' || query) && (
          <button type="button" className="btn ghost sm" onClick={onClear}>
            <Icon name="x" size={12} />
            {t('fpClear')}
          </button>
        )}
        <span className="ff-summary">
          {summary ?? <Skeleton width={260} height={11} />}
        </span>
      </div>

      <div className="fp-table-wrap">
        <table className="fp-table ff-table" aria-busy={!workers || pending}>
          <thead>
            <tr>
              <th>{t('trkColWorker')}</th>
              <th>{t('trkColStatus')}</th>
              {LOOPS.map(loop => <th key={loop} title={t(`trkLoopHint_${loop}`)}>{t(`trkLoop_${loop}`)}</th>)}
              {mayWork && <th aria-label={t('trkRemoveWorker')} />}
            </tr>
          </thead>
          <tbody>
            {(shown ?? []).map(w => (
              <WorkerRow key={w.workerId} worker={w} now={now} locale={locale} terms={terms}
                onRemove={() => {
                  trackerApi.removeWorker(w.workerId)
                    .then(() => {
                      setWorkers(ws => (ws ?? []).filter(x => x.workerId !== w.workerId));
                      setTotal(n => Math.max(0, n - 1));
                      showToast?.(t('trkWorkerRemoved'));
                      onRemoved();
                    })
                    .catch(onError);
                }}
              />
            ))}
            {(!shown || (pending && shown.length === 0)) && SKELETON_ROWS.map(i => <WorkerRowSkeleton key={i} />)}
            {shown?.length === 0 && !pending && (
              <tr><td colSpan={6} className="fp-empty">
                {searching ? t('trkFleetEmptySearch') : filter === 'all' ? t('trkFleetEmpty') : t('trkFleetEmptyFilter')}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      {!searching && <div ref={sentinelRef} style={{ height: 1 }} />}
      <div className="fp-table-foot">
        {shown && !pending
          ? t('trkFleetFoot', { shown: shown.length, n: total, age: relTime(new Date(now).toISOString(), locale) })
          : <Skeleton width={150} height={11} />}
      </div>
    </section>
  );
}

function WorkerRowSkeleton() {
  const pair = (top: number, bottom: number, topH = 13) => (
    <span className="fp-holder">
      <Skeleton width={top} height={topH} />
      <Skeleton width={bottom} height={10} />
    </span>
  );
  return (
    <tr className="ff-skel" aria-hidden>
      <td>{pair(170, 120)}</td>
      <td>{pair(56, 90, 20)}</td>
      <td><Skeleton width={56} height={12} /></td>
      <td><Skeleton width={56} height={12} /></td>
      <td><Skeleton width={56} height={12} /></td>
      <td />
    </tr>
  );
}

function WorkerRow({ worker: w, now, locale, terms, onRemove }: {
  worker: TrackerWorker;
  now: number;
  locale: string;
  terms: readonly string[];
  onRemove: () => void;
}) {
  const { t } = useT();
  const mayWork = useMayWork('tracker.view');
  const state = liveness(w.lastHeartbeatAt, now);
  const beat = relTime(w.lastHeartbeatAt, locale);
  return (
    <tr>
      <td className="ff-wrap">
        <span className="fp-holder">
          <span className="mono"><Hi text={w.workerId} terms={terms} /></span>
          <small><Hi text={t(ROLE_KEY[w.role])} terms={terms} /> · {t('trkStarted', { age: relTime(w.startedAt, locale) })}</small>
        </span>
      </td>
      <td className="ff-wrap">
        <span className="fp-holder">
          <span><StatusChip state={state} /></span>
          <small className={state === 'live' ? undefined : 'fp-warn'}>
            {t('trkBeat', { age: beat })}
          </small>
        </span>
      </td>
      {LOOPS.map(loop => {
        // The api role runs no loops; a worker that never finished one shows a dash.
        const at = w.loops[loop]?.lastSuccessAt ?? null;
        return (
          <td key={loop} className={at ? undefined : 'fp-muted'} title={at ?? undefined}>
            {at ? relTime(at, locale) : '—'}
          </td>
        );
      })}
      {mayWork && <td>
        {state === 'dead' && (
          <button className="btn ghost icon sm" title={t('trkRemoveWorker')} aria-label={t('trkRemoveWorkerOf', { id: w.workerId })}
            onClick={onRemove}>
            <Icon name="trash" size={13} />
          </button>
        )}
      </td>}
    </tr>
  );
}

function MatchesAside({ matches, locale }: { matches: TrackerMatch[] | Unavailable | null; locale: string }) {
  const { t } = useT();
  return (
    <aside className="card fp-activity ff-activity" aria-label={t('trkMatches')} aria-busy={!matches}>
      <div className="card-head">
        <h2 className="card-title">{t('trkMatches')}</h2>
        <span className="card-sub">{t('trkMatchesSub')}</span>
      </div>
      <ul className="fp-log">
        {Array.isArray(matches) && matches.map(m => (
          <li key={m.redditId}>
            {/* Green once the alert went out, amber while it waits for the notify loop. */}
            <i className={`fp-dot ${m.notifiedAt ? 'ff-live' : 'ff-stale'}`}
              title={m.notifiedAt ? t('trkMatchSent') : t('trkMatchQueued')} />
            <div>
              <a className="rt-match" href={m.url} target="_blank" rel="noreferrer">{m.summary ?? m.title}</a>
              <span className="rt-match-meta">
                <span className="mono">r/{m.subreddit}</span>
                {m.price && <b>{m.price}</b>}
              </span>
              <time title={m.discoveredAt}>{relTime(m.discoveredAt, locale)}</time>
            </div>
          </li>
        ))}
        {!matches && SKELETON_ROWS.map(i => (
          <li key={i} aria-hidden>
            <Skeleton width={8} height={8} radius={999} style={{ marginTop: 4 }} />
            <div className="ff-skel-lines">
              <Skeleton width={i % 2 ? 160 : 190} height={12} />
              <Skeleton width={90} height={10} />
            </div>
          </li>
        ))}
        {Array.isArray(matches) && matches.length === 0 && <li className="fp-muted rt-note">{t('trkMatchesEmpty')}</li>}
        {matches === 'unavailable' && <li className="fp-muted rt-note">{t('trkMatchesUnavailable')}</li>}
      </ul>
    </aside>
  );
}

// ─── From a post to an alert ──────────────────────────────────────────────────
// The three loops every worker runs (trackers/reddit/src/loops/), one stage
// each. Counts cover the posts discovered in the last STATS_WINDOW_MS, one
// cohort, so the stages read as a funnel; the tracker never prunes posts, so
// all-time totals only grow. Poll is where the subreddits are edited and
// Evaluate where the model is, beside the live prompt; Notify has no settings
// this page may change.

type Setting = { label: string; value: string; fixed?: boolean; onEdit?: () => void; editLabel?: string };

// The Evaluate settings that are one number each, edited in one dialog.
type NumberSettingName = 'stall' | 'tokens' | 'credit';

function FlowCard({ stats, subs, vendor, rules, live, locale, onSubsChanged, onDeleteSub, onReloadSubs, onSetVendorKey, onEditModel, stallMin, maxTokens, creditUsd, onEditNumber, onError, showToast }: {
  stats: TrackerStats | Unavailable | null;
  subs: TrackerSubreddit[] | null;
  vendor: TrackerVendor | null;
  rules: TrackerRule[] | null;
  live: ConfiguredPrompt | null;
  locale: string;
  onSubsChanged: (update: (prev: TrackerSubreddit[] | null) => TrackerSubreddit[] | null) => void;
  onDeleteSub: (sub: TrackerSubreddit) => void;
  onReloadSubs: () => void;
  onSetVendorKey: () => void;
  onEditModel: () => void;
  stallMin: number | null;
  maxTokens: number | null;
  creditUsd: number | null;
  onEditNumber: (which: NumberSettingName) => void;
  onError: (err: unknown) => void;
  showToast?: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const { t } = useT();
  const mayWork = useMayWork('tracker.view');
  const [stage, setStage] = useState<LoopName>('evaluate');
  const fmt = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const posts = stats && stats !== 'unavailable' ? stats.posts : null;
  const n = (k: PostStatus) => (posts ? posts[k] ?? 0 : undefined);
  const counts = funnelCounts(stats && stats !== 'unavailable' ? stats : null);

  const settings = (k: LoopName): Setting[] => {
    const v = (x: number | undefined) => (x === undefined ? '—' : fmt.format(x));
    switch (k) {
      case 'poll': {
        const on = subs?.filter(s => s.enabled) ?? [];
        const fastest = on.length ? Math.min(...on.map(s => s.poll_interval_seconds)) : null;
        return [
          { label: t('trkSetWatched'), value: subs ? `${on.length} / ${subs.length}` : '—' },
          { label: t('trkSetFastest'), value: fastest === null ? '—' : `${fastest} s` },
          { label: t('trkSetErroring'), value: subs ? String(subredditsErroring(subs, vendor)) : '—' },
          { label: t('trkSetFloor'), value: `${MIN_POLL_INTERVAL_S} s`, fixed: true },
        ];
      }
      case 'evaluate': {
        const oldest = stats && stats !== 'unavailable' ? stats.oldestPending : null;
        return [
          { label: t('trkSetModel'), value: live?.model ?? '—',
            onEdit: live === null || !mayWork ? undefined : onEditModel, editLabel: t('trkEditModel') },
          // These three are read with the settings, which only a manager is sent.
          ...(mayWork ? [{ label: t('trkSetStall'),
            value: stallMin === null ? '—' : stallMin === 0 ? t('trkStallOff') : t('trkStallValue', { n: stallMin }),
            onEdit: stallMin === null ? undefined : () => onEditNumber('stall'), editLabel: t('trkEditStall') },
          { label: t('trkSetMaxTokens'), value: maxTokens === null ? '—' : fmt.format(maxTokens),
            onEdit: maxTokens === null ? undefined : () => onEditNumber('tokens'), editLabel: t('trkEditMaxTokens') },
          { label: t('trkSetCredit'),
            value: creditUsd === null ? '—' : creditUsd === 0 ? t('trkCreditOff') : t('trkCreditValue', { n: fmt.format(creditUsd) }),
            onEdit: creditUsd === null ? undefined : () => onEditNumber('credit'), editLabel: t('trkEditCredit') }] : []),
          { label: t('trkSetRules'), value: rules ? `${rules.filter(r => r.enabled).length} / ${rules.length}` : '—' },
          { label: t('trkSetPending'), value: v(n('new')) },
          { label: t('trkSetRejected'), value: v(n('rejected')) },
          { label: t('trkSetOldest'), value: oldest ? relTime(oldest.discovered_at, locale) : '—' },
          { label: t('trkSetBatch'), value: '3', fixed: true },
        ];
      }
      case 'notify': return [
        { label: t('trkSetQueued'), value: v(n('target')) },
        { label: t('trkSetFailed'), value: v(n('failed')) },
        { label: t('trkSetOnce'), value: t('trkSetOnceValue'), fixed: true },
        { label: t('trkSetBatch'), value: '5', fixed: true },
      ];
    }
  };

  const failed = stats && stats !== 'unavailable' ? stats.failed : [];

  return (
    <section className="card ff-flow" aria-label={t('trkFlowTitle')}>
      <div className="card-head">
        <h2 className="card-title">{t('trkFlowTitle')}</h2>
        <span className="card-sub">{t('trkFlowSub')}</span>
      </div>
      <div className="ff-flow-row" role="tablist" aria-label={t('trkFlowTitle')}>
        {LOOPS.map(k => (
          <button key={k} type="button" role="tab" aria-selected={stage === k}
            className={`ff-stage${k === 'poll' ? '' : ' ff-stage-key'}`} onClick={() => setStage(k)}>
            <span className="ff-stage-title">{t(`trkLoop_${k}`)}</span>
            {stats === null ? <>
              <span className="ff-stage-n"><Skeleton width={46} height={20} /></span>
              <span className="ff-stage-unit"><Skeleton width={64} height={10} /></span>
            </> : <>
              <span className="ff-stage-n">{counts ? fmt.format(counts[k]) : '—'}</span>
              <span className="ff-stage-unit">{counts ? t(`trkFlowUnit_${k}`) : t('trkFlowNotCounted')}</span>
            </>}
          </button>
        ))}
      </div>
      {/* Every stage renders into the same cell and only the picked one
          shows, as on the Facebook page: picking a stage never moves the page. */}
      <div className="ff-flow-stack">
        {LOOPS.map(k => {
          const shown = k === stage;
          return (
            <div key={k} className={`ff-flow-detail${k === 'notify' ? '' : ' ff-flow-detail-rules'}${shown ? '' : ' ff-flow-ghost'}`}
              role={shown ? 'tabpanel' : undefined} aria-hidden={!shown || undefined} {...(shown ? {} : { inert: '' })}>
              <div>
                <div className="ff-flow-head">
                  <h3>{t(`trkLoop_${k}`)}</h3>
                  <span className="mono fp-muted">loops/{k}.ts</span>
                </div>
                <p className="ff-flow-what">{t(`trkFlowWhat_${k}`)}</p>
                <div className="ff-settings">
                  {settings(k).map(s => (
                    <span key={s.label} className={`ff-setting${s.fixed ? ' ff-fixed' : ''}${s.onEdit ? ' rt-editable' : ''}`}
                      title={s.fixed ? t('trkFixedHint') : undefined}>
                      {s.label} <b>{s.value}</b>
                      {s.onEdit && (
                        <button className="btn ghost icon sm" title={s.editLabel} aria-label={s.editLabel} onClick={s.onEdit}>
                          <Icon name="edit" size={11} />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>
              <div className="ff-flow-extra">
                {k === 'poll' && (
                  <SubredditsPanel subs={subs} vendor={vendor} locale={locale} onChanged={onSubsChanged}
                    onDelete={onDeleteSub} onReload={onReloadSubs} onSetVendorKey={onSetVendorKey}
                    onError={onError} showToast={showToast} />
                )}
                {k === 'evaluate' && (
                  <LivePromptPanel prompt={live?.systemPrompt ?? null} />
                )}
                {k === 'notify' && (
                  <>
                    <div className="fp-section-label">{t('trkFailedTitle')}</div>
                    {failed.length
                      ? <ul className="rt-failed">
                          {failed.slice(0, 8).map(f => (
                            <li key={f.reddit_id}>
                              <span>{f.title}</span>
                              <small className="fp-muted">{t('trkFailedAttempts', { n: f.attempts })}</small>
                            </li>
                          ))}
                        </ul>
                      : <span className="fp-muted">{stats && stats !== 'unavailable' ? t('trkFailedNone') : '—'}</span>}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// Read-only: prompt changes go through a trial on the Prompts tab, and
// promoting one folds the enabled rules into the base prompt.
function LivePromptPanel({ prompt }: { prompt: string | null }) {
  const { t } = useT();
  const mayWork = useMayWork('tracker.view');
  return (
    <>
      <div className="fp-section-label">{t('trkLivePromptTitle')}</div>
      <div className="rt-panel rt-live-prompt">
        {prompt === null
          ? <div className="ff-skel-lines" aria-hidden>
              <Skeleton width={320} height={10} /><Skeleton width={280} height={10} /><Skeleton width={300} height={10} />
            </div>
          : <pre>{prompt}</pre>}
      </div>
      {mayWork && <span className="fp-muted rt-help">
        {t('trkLivePromptSub')}{' '}
        <a href={hrefFor('/tracker/prompts')} onClick={onLinkClick('/tracker/prompts')}>{t('trkTabPrompts')}</a>
      </span>}
    </>
  );
}

function SubredditsPanel({ subs, vendor, locale, onChanged, onDelete, onReload, onSetVendorKey, onError, showToast }: {
  subs: TrackerSubreddit[] | null;
  vendor: TrackerVendor | null;
  locale: string;
  onChanged: (update: (prev: TrackerSubreddit[] | null) => TrackerSubreddit[] | null) => void;
  onDelete: (sub: TrackerSubreddit) => void;
  onReload: () => void;
  onSetVendorKey: () => void;
  onError: (err: unknown) => void;
  showToast?: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const { t } = useT();
  const mayWork = useMayWork('tracker.view');
  const [name, setName] = useState('');
  const [interval, setIntervalStr] = useState('90');
  const [formError, setFormError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  // A change here reaches the vendor on the tracker's next pass; the list is
  // read again until none is left waiting, so "pending" doesn't outlive it.
  const waiting = vendorFed(vendor) && vendor?.keyConfigured === true
    && (subs ?? []).some(s => s.enabled && s.vendor_status === 'pending');
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(onReload, VENDOR_PENDING_RELOAD_MS);
    return () => clearTimeout(timer);
  }, [waiting, subs, onReload]);

  function add() {
    const normalized = normalizeSubredditName(name);
    if (!normalized) {
      setFormError(t('trkSubInvalidName'));
      return;
    }
    const seconds = Number(interval);
    if (!Number.isFinite(seconds) || seconds < MIN_POLL_INTERVAL_S) {
      setFormError(t('trkSubInvalidInterval'));
      return;
    }
    setFormError(null);
    setAdding(true);
    trackerApi.addSubreddit({ name: normalized, pollIntervalSeconds: Math.floor(seconds) })
      .then(added => {
        onChanged(prev => {
          const list = (prev ?? []).filter(s => s.name !== added.name);
          return [...list, added].sort((a, b) => a.name.localeCompare(b.name));
        });
        setName('');
        setIntervalStr('90');
        showToast?.(t('trkSubAdded'));
      })
      .catch(onError)
      .finally(() => setAdding(false));
  }

  return (
    <>
      <div className="fp-section-label">{t('trkSubsTitle')}</div>
      <div className="rt-panel">
        {vendor && vendorFed(vendor) && (
          <VendorBar vendor={vendor} locale={locale} onReload={onReload} onSetKey={onSetVendorKey}
            onError={onError} showToast={showToast} />
        )}
        {vendor && vendorFed(vendor) && vendor.keyConfigured && <VendorHealthBar vendor={vendor} locale={locale} />}
        {mayWork && (
          <div className="rt-add">
            <label className="rt-add-name">
              <span className="rt-prefix" aria-hidden>r/</span>
              <input className="input" placeholder="homelabsales" aria-label={t('trkSubName')} autoComplete="off"
                value={name} onChange={e => setName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') add(); }} />
            </label>
            <label className="rt-add-interval">
              <span className="fp-muted">{t('trkEvery')}</span>
              <input className="input" inputMode="numeric" aria-label={t('trkInterval')}
                value={interval} onChange={e => setIntervalStr(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') add(); }} />
              <span className="fp-muted">s</span>
            </label>
            <button className="btn primary sm" onClick={add} disabled={adding}>
              <Icon name="plus" size={13} />
              {t('trkAddSub')}
            </button>
          </div>
        )}
        {formError && <div className="rt-add-error">{formError}</div>}
        <div className="fp-table-wrap">
          <table className="fp-table">
            <thead>
              <tr>
                <th>{t('trkSubName')}</th>
                <th>{vendorFed(vendor) ? t('trkLastPost') : t('trkColLastPolled')}</th>
                <th>{t('trkColClaimedBy')}</th>
                <th>{t('trkColEnabled')}</th>
                {mayWork && <th aria-label={t('trkDeleteSub')} />}
              </tr>
            </thead>
            <tbody>
              {(subs ?? []).map(sub => <SubredditRow key={sub.name} sub={sub} webhook={vendorFed(vendor)} locale={locale}
                behind={vendorFed(vendor) ? feedBehind(vendor, sub.name) : null}
                onChanged={onChanged} onDelete={onDelete} onError={onError} />)}
              {!subs && [0, 1, 2].map(i => (
                <tr key={i} aria-hidden>
                  <td><Skeleton width={120} height={13} /></td>
                  <td><Skeleton width={70} height={12} /></td>
                  <td><Skeleton width={90} height={12} /></td>
                  <td><Skeleton width={30} height={16} radius={999} /></td>
                  <td />
                </tr>
              ))}
              {subs?.length === 0 && <tr><td colSpan={5} className="fp-empty">{t('trkSubsEmpty')}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      {mayWork && <span className="fp-muted rt-help">{t('trkSubNameHelp')} {t('trkIntervalHelp')}</span>}
    </>
  );
}

// The redditapis.com subscription, shown while posts arrive by its webhook:
// whether the tracker's own sync is working, and the key it runs on.
function VendorBar({ vendor, locale, onReload, onSetKey, onError, showToast }: {
  vendor: TrackerVendor;
  locale: string;
  onReload: () => void;
  onSetKey: () => void;
  onError: (err: unknown) => void;
  showToast?: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const { t } = useT();
  const mayWork = useMayWork('tracker.view');
  const [asking, setAsking] = useState(false);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (reloadTimer.current) clearTimeout(reloadTimer.current); }, []);

  function syncNow() {
    setAsking(true);
    trackerApi.syncVendor()
      .then(() => {
        showToast?.(t('trkVendorSyncAsked'));
        // The tracker syncs on its next pass, up to a minute on.
        if (reloadTimer.current) clearTimeout(reloadTimer.current);
        reloadTimer.current = setTimeout(onReload, VENDOR_RELOAD_MS);
      })
      .catch(onError)
      .finally(() => setAsking(false));
  }

  const bad = !vendor.keyConfigured || vendor.lastError !== null;
  return (
    <div className="rt-add" role="status">
      <span className={bad ? 'fp-warn' : 'fp-muted'} style={{ flex: '1 1 240px', fontSize: 12 }}
        title={vendor.lastError ?? undefined}>
        {!vendor.keyConfigured ? t('trkVendorNoKey')
          : vendor.lastError !== null ? t('trkVendorError', { error: vendor.lastError })
          : vendor.lastOkAt ? t('trkVendorOk', { when: relTime(vendor.lastOkAt, locale) })
          : t('trkVendorWaiting')}
      </span>
      {mayWork && <>
        <button className="btn sm" onClick={onSetKey}>{t('trkVendorSetKey')}</button>
        <button className="btn sm" onClick={syncNow} disabled={asking || !vendor.keyConfigured}>
          {t('trkVendorSyncNow')}
        </button>
      </>}
    </div>
  );
}

// The key is never pre-filled: the page only ever knows its last four.
// What the vendor says about the monitor itself: running, its feeds, and the
// last day's deliveries. Being in step, above, says only that the lists match.
function VendorHealthBar({ vendor, locale }: { vendor: TrackerVendor; locale: string }) {
  const { t } = useT();
  const { health: h, healthAt, healthError } = vendor;
  if (!h && !healthError) return null;
  const n = (v: number | null) => (v === null ? '—' : v.toLocaleString(locale));
  const parts: { text: string; bad?: boolean; title?: string }[] = [];
  if (healthError) parts.push({ text: t('trkVendorHealthUnread'), bad: true, title: healthError });
  if (h) {
    parts.push(
      !h.active ? { text: t('trkVendorPaused', { reason: h.pausedReason ?? '—' }), bad: true }
        : vendorStopped(h) ? { text: t('trkVendorNoDest', { reason: h.destinationDetail ?? h.destination ?? '—' }), bad: true }
        : { text: t('trkVendorRunning') },
      { text: t('trkVendorFeeds', { live: n(h.feedsLive), total: n(h.feedsExpected) }), bad: h.feeds === 'degraded' },
      { text: t('trkVendorDelivered', { n: n(h.delivered24h) }) },
      { text: t('trkVendorFailed', { n: n(h.failed24h) }), bad: (h.failed24h ?? 0) > 0 },
      { text: t('trkVendorWithheld', { n: n(h.suppressed24h) }), title: t('trkVendorWithheldHelp') },
    );
    if ((h.missedEstimate ?? 0) > 0) parts.push({ text: t('trkVendorMissed', { n: n(h.missedEstimate) }), bad: true });
    if (h.subredditsTotal !== null) {
      parts.push({ text: t('trkVendorPlan', { used: n(h.subredditsUsed), total: n(h.subredditsTotal) }) });
    }
    if (healthAt) parts.push({ text: t('trkVendorRead', { when: relTime(healthAt, locale) }) });
  }
  return (
    <div className="rt-add rt-vendor-health" role="status" aria-label={t('trkVendorHealth')}>
      {parts.map(p => <span key={p.text} className={p.bad ? 'fp-warn' : 'fp-muted'} title={p.title}>{p.text}</span>)}
    </div>
  );
}

function VendorKeyModal({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const { t } = useT();
  const [status, setStatus] = useState<VendorKeyStatus | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | 'sync' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trackerError, setTrackerError] = useState<string | null>(null);

  const load = useCallback(() =>
    trackerApi.vendorKey().then(setStatus).catch(e => setError(e instanceof Error ? e.message : String(e))),
  []);
  useEffect(() => { void load(); }, [load]);

  async function run(kind: 'save' | 'remove' | 'sync') {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'remove') {
        await trackerApi.removeVendorKey();
        setTrackerError(null);
      } else {
        const r = kind === 'save' ? await trackerApi.setVendorKey(value.trim()) : await trackerApi.resyncVendorKey();
        setTrackerError(r.trackerSynced ? null : (r.trackerError ?? ''));
      }
      if (kind !== 'sync') setValue('');
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const canStore = status?.canStore ?? false;
  const unsynced = status?.configured === true && (trackerError !== null || status.trackerSynced === false);
  return (
    <Modal onClose={onClose} ariaLabel={t('trkVendorKeyLabel')} shellStyle={{ width: 520 }}>
      <div className="modal-head">
        <div className="modal-title">{t('trkVendorKeyLabel')}</div>
      </div>
      <div className="modal-body">
        <div className="field">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <label className="label" htmlFor="trk-vendor-key" style={{ margin: 0 }}>{t('trkVendorKeyLabel')}</label>
            {status && (
              <span className={`chip ${status.configured && !status.unreadable ? 'pos' : 'muted'}`}>
                {status.configured ? t('aiKeySetHere', { last4: status.last4 ?? '' }) : t('aiProviderNoKey')}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input id="trk-vendor-key" className="input mono" type="password" autoComplete="off" style={{ flex: 1 }}
              placeholder={status?.configured ? t('aiKeyReplace') : t('aiKeyPaste')}
              value={value} disabled={!canStore || busy !== null}
              onChange={e => setValue(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && value.trim()) void run('save'); }} autoFocus />
            <button className="btn primary" disabled={!canStore || !value.trim() || busy !== null} onClick={() => run('save')}>
              {busy === 'save' ? t('aiKeyTesting') : t('save')}
            </button>
            {status?.configured && (
              <button className="btn" disabled={busy !== null} onClick={() => run('remove')}>{t('aiKeyRemove')}</button>
            )}
          </div>
          <span className="help">{t('trkVendorKeyHelp')}</span>
          {error && <div className="help rt-help-invalid" role="alert">{error}</div>}
          {status && !status.canStore && <div className="help rt-help-invalid">{t('aiKeyCantStore')}</div>}
          {status?.unreadable && <div className="help rt-help-invalid">{t('aiKeyUnreadable')}</div>}
          {unsynced && (
            <div className="help rt-help-invalid" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>{trackerError || t('aiKeyTrackerUnsynced')}</span>
              <button className="btn sm" disabled={busy !== null} onClick={() => run('sync')}>
                {busy === 'sync' ? t('aiKeyRetrying') : t('aiKeyRetrySync')}
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>{t('close')}</button>
      </div>
    </Modal>
  );
}

function SubredditRow({ sub, webhook, behind, locale, onChanged, onDelete, onError }: {
  sub: TrackerSubreddit;
  // Posts arrive by the vendor's webhook: the row shows its subscription.
  webhook: boolean;
  // The vendor's trouble with this subreddit's feed.
  behind: VendorFeedBehind | null;
  locale: string;
  onChanged: (update: (prev: TrackerSubreddit[] | null) => TrackerSubreddit[] | null) => void;
  onDelete: (sub: TrackerSubreddit) => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useT();
  const mayWork = useMayWork('tracker.view');
  const refused = webhook && sub.vendor_status === 'refused';
  const erroring = sub.enabled && (webhook ? refused || behind !== null : sub.consecutive_errors > 0);
  const status = !sub.enabled ? null
    : webhook && behind && !refused ? t(behind.state === 'held' ? 'trkSubFeedHeld' : 'trkSubFeedBehind')
    : webhook ? (sub.vendor_status ? t(VENDOR_STATUS_KEY[sub.vendor_status]) : null)
    : erroring ? t('trkSubErrors', { n: sub.consecutive_errors, status: sub.last_status ?? '—' })
    : sub.last_status;
  return (
    <tr className={sub.enabled ? undefined : 'rt-off'}>
      <td>
        <span className="fp-holder">
          <span className="mono">r/{sub.name}</span>
          <small>{t('trkEveryN', { n: sub.poll_interval_seconds })}</small>
        </span>
      </td>
      <td>
        <span className="fp-holder">
          <span className={sub.last_polled_at ? undefined : 'fp-muted'}>
            {sub.last_polled_at ? relTime(sub.last_polled_at, locale) : t('trkNever')}
          </span>
          {status && (
            <small className={erroring ? 'fp-warn' : undefined} title={(refused ? sub.vendor_error : behind?.error) ?? undefined}>
              {status}
            </small>
          )}
        </span>
      </td>
      <td className={sub.claimed_by ? 'mono' : 'fp-muted'}>{sub.claimed_by ?? '—'}</td>
      <td>
        {!mayWork ? (sub.enabled ? t('trkSubOn') : t('trkSubOff')) : <Toggle checked={sub.enabled} onChange={enabled => {
          trackerApi.updateSubreddit(sub.name, { enabled })
            .then(updated => onChanged(prev => (prev ?? []).map(s => s.name === updated.name ? updated : s)))
            .catch(onError);
        }} />}
      </td>
      {mayWork && <td>
        <button className="btn ghost icon sm" title={t('trkDeleteSub')} onClick={() => onDelete(sub)}>
          <Icon name="trash" size={13} />
        </button>
      </td>}
    </tr>
  );
}

function ModelModal({ model, onClose, onSaved, onError }: {
  model: string;
  onClose: () => void;
  onSaved: (model: string) => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useT();
  const [value, setValue] = useState(model);
  const [saving, setSaving] = useState(false);
  // The tracker's 409 (no key there for this provider), for the model it named.
  const [refused, setRefused] = useState<{ model: string; why: string } | null>(null);
  const { models } = useAiModels();
  const trackerProviders = useTrackerAiProviders();
  const next = value.trim();
  const problem = evaluatorModelProblem(next, models);
  const hint = next === '' ? null
    : problem === 'shape' ? t(modelShapeHintKey(next))
    : problem === 'unlisted' ? t('trkModelUnlisted')
    : refused?.model === next ? refused.why
    : null;
  const canSave = problem === null && next !== model && refused?.model !== next;

  function save() {
    if (!canSave || saving) return;
    setSaving(true);
    trackerApi.setModel(next).then(onSaved)
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 409) setRefused({ model: next, why: err.message });
        else onError(err);
      })
      .finally(() => setSaving(false));
  }

  return (
    <Modal onClose={onClose} ariaLabel={t('trkEditModel')} shellStyle={{ width: 560 }} shellClassName="rt-model-modal">
      <div className="modal-head">
        <div className="modal-title">{t('trkEditModel')}</div>
      </div>
      <div className="modal-body">
        <div className="field">
          <label className="label" htmlFor="trk-model">{t('trkSetModel')}</label>
          <ProviderModelSelect id="trk-model" value={value} onChange={setValue} filter={EVALUATOR_MODEL}
            providers={trackerProviders} noKeyText={t('aiProviderNoTrackerKey')}
            invalid={hint !== null} unavailableText={t('trkModelsUnavailable')} />
          <span className={`help${hint !== null ? ' rt-help-invalid' : ''}`}>
            {hint ?? t('trkModelHelp')}
          </span>
        </div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>{t('cancel')}</button>
        <button className="btn primary" disabled={!canSave || saving} onClick={save}>
          {t('save')}
        </button>
      </div>
    </Modal>
  );
}

// One number, checked as the tracker checks it. A whole `step` takes digits only.
function NumberSettingModal({ title, label, help, invalidText, value, min, max, step, onSave, onClose, onSaved, onError }: {
  title: string;
  label: string;
  help: string;
  invalidText: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onSave: (n: number) => Promise<number>;
  onClose: () => void;
  onSaved: (n: number) => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useT();
  const [text, setText] = useState(String(value));
  const [saving, setSaving] = useState(false);
  const next = parseNumberSetting(text, { min, max, whole: Number.isInteger(step) });
  const invalid = next === null;
  const canSave = !invalid && next !== value;

  function save() {
    if (!canSave || saving || next === null) return;
    setSaving(true);
    onSave(next).then(onSaved).catch(onError).finally(() => setSaving(false));
  }

  return (
    <Modal onClose={onClose} ariaLabel={title} shellStyle={{ width: 480 }}>
      <div className="modal-head">
        <div className="modal-title">{title}</div>
      </div>
      <div className="modal-body">
        <div className="field">
          <label className="label" htmlFor="trk-number-setting">{label}</label>
          <input id="trk-number-setting" className="input" type="number" min={min} max={max} step={step}
            value={text} onChange={e => setText(e.target.value)} aria-invalid={invalid || undefined}
            onKeyDown={e => { if (e.key === 'Enter') save(); }} autoFocus />
          <span className={`help${invalid ? ' rt-help-invalid' : ''}`}>
            {invalid ? invalidText : help}
          </span>
        </div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>{t('cancel')}</button>
        <button className="btn primary" disabled={!canSave || saving} onClick={save}>
          {t('save')}
        </button>
      </div>
    </Modal>
  );
}
