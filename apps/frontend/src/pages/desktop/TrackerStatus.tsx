import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { Skeleton } from '../../components/Skeleton';
import { useMayWork } from '../../lib/access';
import { relTime } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { hrefFor, onLinkClick } from '../../lib/route';
import {
  feedBehind, statusProblems, trackerApi, vendorFed, vendorStopped,
  type TrackerStats, type TrackerSubreddit, type TrackerVendor,
} from '../../lib/tracker';
import type { Liveness } from '../../lib/workerLiveness';

// ─── Is the Reddit monitor working ────────────────────────────────────────────
// One page for the whole chain: the redditapis.com monitor that finds posts,
// each subreddit's feed on it, and the workers that judge them. The tracker
// alerts the ops Telegram group from the same readings (its loops/watch.ts).

// How long after "Sync now" the page is read again: the tracker's loops wake
// once a minute, and a pass over a dozen subreddits takes seconds.
const SYNC_RELOAD_MS = 75_000;
export const TRACKER_SETTINGS_PATH = '/tracker/settings';

type Unavailable = 'unavailable';
type Props = {
  subs: TrackerSubreddit[] | null;
  vendor: TrackerVendor | null;
  counts: Record<Liveness, number> | Unavailable | null;
  stats: TrackerStats | Unavailable | null;
  locale: string;
  onReload: () => void;
  onError: (err: unknown) => void;
  showToast?: (msg: string, kind?: 'success' | 'error') => void;
};

type Kpi = { label: string; value: string; sub?: string; bad?: boolean };

export function StatusCard({ subs, vendor, counts, stats, locale, onReload, onError, showToast }: Props) {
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
        if (reloadTimer.current) clearTimeout(reloadTimer.current);
        reloadTimer.current = setTimeout(onReload, SYNC_RELOAD_MS);
      })
      .catch(onError)
      .finally(() => setAsking(false));
  }

  const n = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString(locale));
  const fed = vendorFed(vendor);
  const h = fed ? vendor?.health ?? null : null;
  const workers = counts === null || counts === 'unavailable' ? null : counts;
  const posts = stats === null || stats === 'unavailable' ? null : stats;
  const loading = subs === null || counts === null || stats === null;
  const problems = loading ? [] : statusProblems(vendor, subs, workers, posts);

  const monitor: Kpi[] = h ? [
    { label: t('trkStMonitor'), value: vendorStopped(h) ? t('trkStStopped') : t('trkStRunning'), bad: vendorStopped(h),
      sub: vendor?.healthAt ? t('trkVendorRead', { when: relTime(vendor.healthAt, locale) }) : undefined },
    { label: t('trkStFeeds'), value: t('trkPromptOf', { x: n(h.feedsLive), n: n(h.feedsExpected) }), bad: h.feeds === 'degraded',
      sub: (h.missedEstimate ?? 0) > 0 ? t('trkVendorMissed', { n: n(h.missedEstimate) }) : undefined },
    { label: t('trkStDelivered'), value: n(h.delivered24h), sub: t('trkVendorWithheld', { n: n(h.suppressed24h) }) },
    { label: t('trkStFailed'), value: n(h.failed24h), bad: (h.failed24h ?? 0) > 0 },
    { label: t('trkStPlan'), value: t('trkPromptOf', { x: n(h.subredditsUsed), n: n(h.subredditsTotal) }), sub: t('trkStPlanSub') },
  ] : [];
  const oldest = posts?.oldestPending?.discovered_at;
  const tracker: Kpi[] = [
    { label: t('trkStWorkers'), value: n(workers?.live), bad: workers?.live === 0,
      sub: workers ? t('trkStWorkersSub', { stale: workers.stale, dead: workers.dead }) : undefined },
    { label: t('trkStWaiting'), value: posts ? n(posts.posts.new ?? 0) : '—',
      sub: oldest ? t('trkStOldest', { when: relTime(oldest, locale) }) : undefined },
    { label: t('trkStAlerts'), value: posts ? n(posts.posts.notified ?? 0) : '—' },
  ];

  return (
    <section className="card rt-analytics" aria-label={t('trkStatusCardTitle')} aria-busy={loading}>
      <div className="card-head">
        <div>
          <h2 className="card-title">{t('trkStatusCardTitle')}</h2>
          <span className="card-sub">{t('trkStatusSub')}</span>
        </div>
        {mayWork && fed && (
          <button className="btn sm" onClick={syncNow} disabled={asking || !vendor?.keyConfigured}>{t('trkStCheckNow')}</button>
        )}
      </div>
      <div className="card-body rt-an-body">
        {loading ? <Skeleton width="100%" height={44} />
          : problems.length === 0 ? (
            <div className="rt-seen-note rt-st-ok" role="status"><Icon name="check" size={16} /><span>{t('trkStAllGood')}</span></div>
          ) : (
            <ul className="rt-st-problems" role="status">
              {problems.map(p => (
                <li key={p.key}>
                  <Icon name="alert" size={16} />
                  <span>
                    {t(p.key, p.vars)}
                    {p.key === 'trkStNoKey' && mayWork && <>{' '}
                      <a href={hrefFor(TRACKER_SETTINGS_PATH)} onClick={onLinkClick(TRACKER_SETTINGS_PATH)}>{t('trkVendorSetKey')}</a>
                    </>}
                  </span>
                </li>
              ))}
            </ul>
          )}

        {fed && (
          <div className="rt-an-panel">
            <div className="fp-section-label">{t('trkStMonitorSection')}</div>
            {h ? <Kpis items={monitor} />
              : <p className="fp-muted rt-note">{vendor?.keyConfigured ? t('trkStNoReading') : t('trkStNeedsKey')}</p>}
          </div>
        )}

        <div className="rt-an-panel">
          <div className="fp-section-label">{t('trkStTrackerSection')}</div>
          <Kpis items={tracker} />
        </div>

        <div className="rt-an-panel">
          <div className="fp-section-label">{t('trkSubsTitle')}</div>
          <FeedsTable subs={subs} vendor={vendor} locale={locale} />
        </div>
      </div>
    </section>
  );
}

function Kpis({ items }: { items: Kpi[] }) {
  return (
    <div className="rt-an-kpis">
      {items.map(k => (
        <div key={k.label} className={`kpi rt-an-kpi${k.bad ? ' rt-an-bad' : ''}`}>
          <div className="kpi-label">{k.label}</div>
          <div className="kpi-value mono">{k.value}</div>
          {k.sub && <div className="rt-an-kpi-sub">{k.sub}</div>}
        </div>
      ))}
    </div>
  );
}

function FeedsTable({ subs, vendor, locale }: {
  subs: TrackerSubreddit[] | null; vendor: TrackerVendor | null; locale: string;
}) {
  const { t } = useT();
  const fed = vendorFed(vendor);
  const on = subs?.filter(s => s.enabled);
  return (
    <div className="fp-table-wrap">
      <table className="fp-table rt-an-table">
        <thead>
          <tr>
            <th>{t('trkSubName')}</th>
            <th>{fed ? t('trkLastPost') : t('trkColLastPolled')}</th>
            <th>{t('trkStColFeed')}</th>
          </tr>
        </thead>
        <tbody>
          {!on && <tr><td colSpan={3}><Skeleton width="100%" height={12} /></td></tr>}
          {on?.length === 0 && <tr><td colSpan={3} className="fp-muted">{t('trkSubsEmpty')}</td></tr>}
          {on?.map(s => {
            const f = feedState(s, vendor);
            return (
              <tr key={s.name}>
                <td className="mono">r/{s.name}</td>
                <td className="fp-muted">{s.last_polled_at ? relTime(s.last_polled_at, locale) : t('trkNever')}</td>
                <td>
                  <span className={`fp-chip ${f.tone}`}>{t(f.key, f.vars)}</span>
                  {f.detail && <> <small className="fp-muted">{f.detail}</small></>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function feedState(s: TrackerSubreddit, vendor: TrackerVendor | null): {
  key: string; vars?: Record<string, string | number>; tone: string; detail?: string | null;
} {
  if (!vendorFed(vendor)) {
    return s.consecutive_errors > 0
      ? { key: 'trkSubErrors', vars: { n: s.consecutive_errors, status: s.last_status ?? '—' }, tone: 'ff-stale' }
      : { key: 'trkStFeedLive', tone: 'ff-live' };
  }
  if (s.vendor_status === 'refused') return { key: 'trkSubRefused', tone: 'ff-stale', detail: s.vendor_error };
  const behind = feedBehind(vendor, s.name);
  if (behind) {
    return { key: behind.state === 'held' ? 'trkSubFeedHeld' : 'trkSubFeedBehind', tone: 'ff-stale', detail: behind.error };
  }
  if (s.vendor_status === 'pending') return { key: 'trkSubPending', tone: 'ff-stale' };
  // Live only on the vendor's word: without a reading nobody knows.
  return vendor?.health?.feeds === 'live' || vendor?.health?.feeds === 'degraded'
    ? { key: 'trkStFeedLive', tone: 'ff-live' }
    : { key: 'trkStFeedUnknown', tone: '' };
}
