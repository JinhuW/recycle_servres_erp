import { FB_PROXY_EXHAUSTED_AFTER } from '@recycle-erp/shared';
import { Fragment, useMemo, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { TableSkeleton } from '../../../components/Skeleton';
import { handleFetchError, showSuccessToast } from '../../../lib/errorToast';
import { poolApi, type FbProxyMark } from '../../../lib/facebookPool';
import {
  FLEET_PROXY_BUCKET_MS, FLEET_PROXY_SLOW_MS, fleetApi,
  fleetExitPointText, type FleetIpUsage, type FleetProxy, type FleetProxyHealth, type FleetProxyHealthAnswer, type FleetProxyHealthState, type FleetProxySource,
} from '../../../lib/fleet';
import { useT } from '../../../lib/i18n';
import { relTime } from '../../../lib/format';
import { ProxyDialog, RemoveProxyDialog } from './FleetProxies';
import { easternClock } from './fleetBoard';
import { IpAccounts, ReusableDialog } from './ProxyIpAccounts';
import { proxyCrowding, proxyExitFlags, proxyRotation, type ProxyExitFlag, type ProxyRotation } from './proxyRules';
import { agoLabel, Clock, EmptyRow, Legend, UnavailableCard, useFleetMirror, useFleetPoll, WorkerLink } from './shared';

// ─── Proxies ──────────────────────────────────────────────────────────────────
// Every proxy port the fleet browses through: the ERP's list, and the ports
// the homelab workers dial (rs_console checks those, since it holds their
// logins). The backend checks each through itself every five minutes and
// keeps the answers, so a row says how the port answers now and how it did
// over the day. The ERP's own rows are also where that list is edited; the
// homelab's ports belong to rs_console and stay read-only here.

// The legend filters by health only, and coarsely: a slow port still works,
// and a port not checked yet shows under All. Whether the IP must be rotated
// is a label on the row, not a state (proxyRotation).
const BUCKETS = ['working', 'down'] as const;
type Bucket = (typeof BUCKETS)[number];
const bucketOf = (s: FleetProxyHealthState): Bucket | null => (s === 'up' || s === 'degraded' ? 'working' : s === 'down' ? 'down' : null);
export const STATE_CHIP: Record<FleetProxyHealthState, string> = { up: 'chip pos', degraded: 'chip warn', down: 'chip neg', unchecked: 'chip muted' };
export const STATE_KEY: Record<FleetProxyHealthState, string> = {
  up: 'fleetProxyUp', degraded: 'fleetProxyDegraded', down: 'fleetProxyDown', unchecked: 'fleetProxyUnchecked',
};
const BUCKET_KEY: Record<Bucket | 'all', string> = { all: 'fleetSegAll', working: 'fleetProxyWorking', down: 'fleetProxyDown' };
const BUCKET_HINT: Record<Bucket | 'all', string> = { all: 'fleetProxyHintAll', working: 'fleetProxyHintWorking', down: 'fleetProxyHintDown' };
const BUCKET_DOT: Record<Bucket | 'all', string> = { all: 'fleet-dot-all', working: 'fleet-dot-pos', down: 'fleet-dot-neg' };
const SOURCE_KEY: Record<FleetProxySource, string> = { erp: 'fleetProxySourceErp', coordinator: 'fleetProxySourceCoordinator' };
// Rows to rotate first, then down ones: the rows that need a hand.
const STATE_ORDER: Record<FleetProxyHealthState, number> = { down: 0, degraded: 1, unchecked: 2, up: 3 };

type Data = {
  health: FleetProxyHealthAnswer; marks: FbProxyMark[] | null; proxies: FleetProxy[]; limit: number; ipLimit: number;
  /** The accounts behind each exit IP; the rows stand without them. */
  ips: FleetIpUsage[] | null;
};
/** The ERP's proxy list behind the rows, for the Used by load and the edit actions. */
type Editing = {
  proxies: readonly FleetProxy[]; limit: number; ipLimit: number; ips?: readonly FleetIpUsage[] | null;
  onEdit?: (p: FleetProxy) => void; onRemove?: (p: FleetProxy) => void; onReusable?: (u: FleetIpUsage) => void;
};
const DEFAULT_LIMIT = 2;
type Filter = { state: Bucket | 'all'; source: FleetProxySource | ''; q: string };

/** Whether a row matches the search box: label, host:port, exit, city, worker or account. */
export function proxyMatches(p: FleetProxyHealth, q: string): boolean {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = [
    p.label, p.exit, `${p.host}:${p.port}`, p.last?.exit_ip, p.last?.city, p.last?.region, p.last?.org, p.last?.timezone, p.previous_ip,
    ...p.workers, ...p.slots.map(s => `#${s.account_no}`),
  ].filter(Boolean).join(' ').toLowerCase();
  return terms.every(term => hay.includes(term));
}

export function FleetProxiesTab() {
  const { t } = useT();
  const mirror = useFleetMirror();
  const { data, reload } = useFleetPoll<Data>(() => Promise.all([
    fleetApi.proxyHealth(),
    // The failed-account marks are the pool's; the table stands without them.
    poolApi.proxies().then(r => r.proxies).catch(() => null),
    fleetApi.proxies(),
    fleetApi.settings().catch(() => null),
    fleetApi.ips().then(a => a.ips).catch(() => null),
  ]).then(([health, marks, proxies, settings, ips]) => ({
    health, marks, proxies, ips, limit: settings?.max_accounts_per_proxy ?? DEFAULT_LIMIT, ipLimit: settings?.max_accounts_per_ip ?? 0,
  })));
  const [busy, setBusy] = useState<number | 'all' | null>(null);
  const [filter, setFilter] = useState<Filter>({ state: 'all', source: '', q: '' });
  const [editing, setEditing] = useState<FleetProxy | 'new' | null>(null);
  const [removing, setRemoving] = useState<FleetProxy | null>(null);
  const [reusing, setReusing] = useState<FleetIpUsage | null>(null);

  if (data === 'unavailable') return <UnavailableCard text={t('fleetNotServed')} />;
  const health = data?.health;
  const rows = health?.proxies ?? [];
  const count = (b: Bucket) => rows.filter(p => bucketOf(p.state) === b).length;
  const rotate = rows.filter(p => proxyRotation(p, data?.marks ?? null)).length;

  const check = async (id?: number) => {
    if (busy !== null) return;
    setBusy(id ?? 'all');
    try {
      const answer = await fleetApi.checkProxies(id);
      showSuccessToast(t('fleetProxyChecked', { n: id === undefined ? answer.proxies.length : 1 }));
      reload();
    } catch (e) {
      handleFetchError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fp-pool">
      <div className="fleet-tab-head">
        <p className="fleet-lede">
          {health && (health.round_at
            ? t('fleetProxiesLede', { n: rows.length, working: count('working'), down: count('down'), rotate, ago: agoLabel(t, health.round_at) })
            : t('fleetProxiesLedeNever', { n: rows.length }))}
        </p>
        {!mirror && (
          <div className="page-actions">
            <button type="button" className="btn" onClick={() => setEditing('new')}>
              <Icon name="plus" size={14} />{t('fleetProxyAdd')}
            </button>
            <button type="button" className="btn primary" onClick={() => check()} disabled={!health || busy !== null}>
              <Icon name="refresh" size={14} />{t('fleetProxyCheckAll')}
            </button>
          </div>
        )}
      </div>
      {health?.coordinator === 'unsupported' && <UnavailableCard text={t('fleetProxyCoordUnsupported')} />}
      {health?.coordinator === 'unreachable' && <UnavailableCard text={t('fleetProxyCoordUnreachable')} />}
      <section className="card fleet-card" aria-label={t('fleetProxiesTitle')}>
        {data === null ? <TableSkeleton rows={6} cols={8} />
          : <ProxiesHealthTable rows={rows} marks={data.marks} filter={filter} onFilter={setFilter} busy={busy} onCheck={mirror ? undefined : check}
              editing={{
                proxies: data.proxies, limit: data.limit, ipLimit: data.ipLimit, ips: data.ips,
                ...(mirror ? {} : { onEdit: setEditing, onRemove: setRemoving, onReusable: setReusing }),
              }} />}
      </section>
      {editing && (
        <ProxyDialog proxy={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
          onDone={() => { setEditing(null); reload(); }} />
      )}
      {removing && (
        <RemoveProxyDialog proxy={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); reload(); }} />
      )}
      {reusing && <ReusableDialog usage={reusing} onClose={() => setReusing(null)} onDone={() => { setReusing(null); reload(); }} />}
    </div>
  );
}

export function ProxiesHealthTable({ rows, marks, filter, onFilter, busy, onCheck, editing, now = Date.now() }: {
  rows: readonly FleetProxyHealth[]; marks: readonly FbProxyMark[] | null; filter: Filter; onFilter: (f: Filter) => void;
  // Without one the rows carry no check button: a mirror's checks are prod's.
  busy: number | 'all' | null; onCheck?: (id?: number) => void; editing?: Editing; now?: number;
}) {
  const { t, locale } = useT();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const counts = useMemo(() => {
    const out = { all: rows.length, working: 0, down: 0 };
    for (const p of rows) {
      const b = bucketOf(p.state);
      if (b) out[b] += 1;
    }
    return out;
  }, [rows]);
  const sources = useMemo(() => [...new Set(rows.map(p => p.source))], [rows]);
  const usageByIp = useMemo(() => new Map((editing?.ips ?? []).map(u => [u.ip, u])), [editing?.ips]);
  const shown = useMemo(() => rows
    .map(p => ({ p, rotation: proxyRotation(p, marks) }))
    .filter(({ p }) => (filter.state === 'all' || bucketOf(p.state) === filter.state)
      && (!filter.source || p.source === filter.source) && proxyMatches(p, filter.q))
    .sort((a, b) => Number(!!b.rotation) - Number(!!a.rotation) || STATE_ORDER[a.p.state] - STATE_ORDER[b.p.state]
      || a.p.source.localeCompare(b.p.source) || a.p.exit.localeCompare(b.p.exit)),
  [rows, marks, filter]);
  const set = (patch: Partial<Filter>) => onFilter({ ...filter, ...patch });
  const toggle = (k: string) => setOpen(o => {
    const next = new Set(o);
    if (!next.delete(k)) next.add(k);
    return next;
  });
  const cols = 8;
  const ipLimit = editing?.ipLimit ?? 0;

  return (
    <>
      <div className="fp-toolbar fleet-toolbar">
        <Legend buckets={BUCKETS} counts={counts} value={filter.state} onChange={state => set({ state })}
          label={k => t(BUCKET_KEY[k])} dotClass={k => BUCKET_DOT[k]}
          hint={k => t(BUCKET_HINT[k], { s: FLEET_PROXY_SLOW_MS / 1000 })} />
        {sources.length > 1 && (
          <select className="input fleet-select" value={filter.source} aria-label={t('fleetEverySource')}
            onChange={e => set({ source: e.target.value as Filter['source'] })}>
            <option value="">{t('fleetEverySource')}</option>
            {sources.map(s => <option key={s} value={s}>{t(SOURCE_KEY[s])}</option>)}
          </select>
        )}
        <label className="toolbar-search">
          <Icon name="search" size={14} />
          <input className="input" type="search" value={filter.q} autoComplete="off" placeholder={t('fleetSearchProxies')}
            aria-label={t('fleetSearchProxies')} onChange={e => set({ q: e.target.value })} />
        </label>
      </div>
      <div className="fp-table-wrap fleet-table-cap fleet-table-tall">
        <table className="fp-table fleet-table fleet-proxies">
          <thead>
            <tr>
              <th>{t('fleetColProxyPort')}</th>
              <th>{t('fleetColHealth')}</th>
              <th className="num">{t('fleetColLatency')}</th>
              <th>{t('fleetColExit')}</th>
              <th>{t('fleetColDay')}</th>
              <th>{t('fleetColChecked')}</th>
              <th>{t('fleetColUsedBy')}</th>
              <th aria-label={t('fleetColActions')} />
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && <EmptyRow cols={cols}>{rows.length === 0 ? t('fleetProxiesNone') : t('fleetProxiesNoMatch')}</EmptyRow>}
            {shown.map(({ p, rotation }) => {
              const mark = rotation?.why === 'exhausted' ? rotation.mark : proxyMarkOf(marks, p);
              const last = p.last;
              const key = `${p.source}:${p.proxy_id ?? p.exit}`;
              const usage = p.load_ip ? usageByIp.get(p.load_ip) : undefined;
              const showUsage = !!usage && ipLimit > 0 && (usage.used > 0 || usage.accounts.length > 0);
              const unfolded = showUsage && open.has(key);
              const where = last ? [last.city, last.region, last.country].filter(Boolean).join(', ') : '';
              const rowBusy = busy === 'all' || (p.proxy_id !== null && busy === p.proxy_id);
              const own = p.proxy_id === null ? undefined : editing?.proxies.find(x => x.id === p.proxy_id);
              const load = own ? own.exit_load : 0;
              const users = p.load_ip ? p.exit_load : 0;
              const crowding = proxyCrowding(users);
              const crowdReason = crowding && t(crowding === 'over' ? 'fleetProxyCrowdOver' : 'fleetProxyCrowdWarn', { n: users, ip: p.load_ip ?? '' });
              return (
                <Fragment key={key}>
                <tr>
                  <td>
                    <span className="fp-holder">
                      <span>
                        {p.label ?? <span className="mono">{`${p.host}:${p.port}`}</span>} <span className="chip muted">{t(SOURCE_KEY[p.source])}</span>
                      </span>
                      {p.label && <small className="mono">{`${p.host}:${p.port}`}</small>}
                    </span>
                  </td>
                  <td>
                    <span className="fp-holder">
                      <span>
                        <span className={STATE_CHIP[p.state]}>{t(STATE_KEY[p.state])}</span>
                        {rotation && <> <RotateChip rotation={rotation} ip={p.load_ip ?? last?.exit_ip ?? ''} max={ipLimit} /></>}
                      </span>
                      {mark && !mark.exhausted && <small className="fp-warn" title={t('fbcProxyFailedHint', { max: FB_PROXY_EXHAUSTED_AFTER })}>
                        {t('fleetProxyFailedOf', { n: mark.failed, max: FB_PROXY_EXHAUSTED_AFTER + 1 })}
                      </small>}
                      {p.state === 'degraded' && <small className="fp-warn">
                        {last?.ok ? t('fleetProxyDegradedSlow', { s: FLEET_PROXY_SLOW_MS / 1000 }) : t('fleetProxyDegradedMissed')}
                      </small>}
                      {last && !last.ok && <small className="fp-warn">{last.error}</small>}
                    </span>
                  </td>
                  <td className="num mono">{last?.latency_ms != null && last.ok ? `${last.latency_ms} ms` : '—'}</td>
                  <td>
                    {last?.exit_ip ? (
                      <span className="fp-holder">
                        <span className="mono" title={last.org ?? undefined}>{last.exit_ip}</span>
                        <small>
                          {where || '—'}
                          {p.previous_ip && !p.exit_change && <> · <span className="fp-warn" title={t('fleetProxyIpChangedHint')}>{t('fleetProxyIpChanged', { ip: p.previous_ip })}</span></>}
                        </small>
                      </span>
                    ) : <span className="fp-muted">—</span>}
                    {showUsage && (
                      <button type="button" className={`fleet-ip-toggle${usage.used_up ? ' is-out' : usage.used >= ipLimit - 1 ? ' is-near' : ''}`}
                        aria-expanded={unfolded} onClick={() => toggle(key)} title={t('fleetIpUsedOfHint', { max: ipLimit })}>
                        <Icon name={unfolded ? 'chevronDown' : 'chevronRight'} size={11} />
                        {t('fleetIpUsedOf', { n: usage.used, max: ipLimit })}
                      </button>
                    )}
                    <ExitFlags flags={proxyExitFlags(p, now)} now={now} />
                  </td>
                  <td>
                    <span className="fp-holder">
                      <DayStrip buckets={p.buckets} now={now} locale={locale} />
                      <small>{p.uptime === null ? '—' : t('fleetProxyUptime', { pct: Math.round(p.uptime * 1000) / 10, n: p.checks })}</small>
                    </span>
                  </td>
                  <td><Clock at={last?.at} now={now} /></td>
                  <td>
                    <span className="fleet-proxy-used">
                      {crowding && <span className={`fleet-proxy-crowd is-${crowding}`} role="img" title={crowdReason ?? undefined} aria-label={crowdReason ?? undefined} />}
                      <span>
                        {(own || p.slots.length > 0) && (
                          <span className="fp-holder">
                            {own && editing && (
                              <span className={load >= editing.limit ? 'fp-warn' : undefined}>{t('fleetProxyUses', { n: load, max: editing.limit })}</span>
                            )}
                            {p.slots.map(s => (
                              <small key={s.account_no}>{t('fleetAccountN', { no: s.account_no })}{s.parked && ` · ${t('fleetProxyParked')}`}</small>
                            ))}
                          </span>
                        )}
                        {p.workers.length > 0 && <span className="fleet-proxy-workers">{p.workers.map(w => <WorkerLink key={w} id={w} />)}</span>}
                        {!own && !p.slots.length && !p.workers.length && <span className="fp-muted">{t('fleetProxyNobody')}</span>}
                      </span>
                    </span>
                  </td>
                  <td className="fleet-row-actions">
                    {onCheck && (
                      <button type="button" className="btn ghost icon sm" onClick={() => onCheck(p.proxy_id ?? undefined)}
                        disabled={busy !== null || p.proxy_id === null} aria-busy={rowBusy}
                        title={p.proxy_id === null ? t('fleetProxyCheckOneHomelab') : t('fleetProxyCheckOne')} aria-label={t('fleetProxyCheckOne')}>
                        <Icon name="refresh" size={13} />
                      </button>
                    )}
                    {own && editing?.onEdit && (
                      <button type="button" className="btn ghost icon sm" onClick={() => editing.onEdit?.(own)}
                        aria-label={t('fleetProxyEditTitle', { label: own.label })} title={t('fleetProxyEditTitle', { label: own.label })}>
                        <Icon name="edit" size={13} />
                      </button>
                    )}
                    {own && editing?.onRemove && (
                      <button type="button" className="btn ghost icon sm" onClick={() => editing.onRemove?.(own)}
                        aria-label={t('fleetProxyRemove')} title={t('fleetProxyRemove')}>
                        <Icon name="trash" size={13} />
                      </button>
                    )}
                  </td>
                </tr>
                {unfolded && (
                  <tr className="fleet-ip-accounts-row">
                    <td colSpan={cols}>
                      <div className="fleet-ip-fold">
                        <IpAccounts usage={usage} now={now} />
                        <div className="fleet-ip-fold-foot">
                          <span className="fp-muted">
                            {usage.reset_at
                              ? t('fleetIpLastReset', { ago: relTime(usage.reset_at, locale), name: usage.reset_by ?? '—' })
                              : t('fleetIpNeverResetLine')}
                          </span>
                          {editing?.onReusable && usage.used > 0 && (
                            <button type="button" className={`btn sm${usage.used_up ? ' primary' : ''}`} onClick={() => editing.onReusable?.(usage)}
                              title={t('fleetIpReusableHint')}>
                              <Icon name="refresh" size={13} />{t('fleetIpReusable')}
                            </button>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

const exitPoint = fleetExitPointText;

const proxyMarkOf = (marks: readonly FbProxyMark[] | null, p: Pick<FleetProxyHealth, 'exit'>) => marks?.find(m => m.url === p.exit);

/** The one label that says this port's IP must be rotated in Decodo, the hover saying why. */
function RotateChip({ rotation, ip, max }: { rotation: ProxyRotation; ip: string; max: number }) {
  const { t, locale } = useT();
  const hint = rotation.why === 'exhausted'
    ? t('fleetProxyRotateExhaustedHint', {
      n: rotation.mark.failed, ip,
      since: rotation.mark.exhaustedAt ? relTime(new Date(rotation.mark.exhaustedAt).toISOString(), locale) : '',
    })
    : t('fleetProxyRotateUsedUpHint', { n: rotation.used, max, ip });
  return <span className="chip neg" title={hint}>{t('fleetProxyRotateIp')}</span>;
}

/** Report only: each chip names a problem with the port's exit, the hover its detail. */
function ExitFlags({ flags, now }: { flags: readonly ProxyExitFlag[]; now: number }) {
  const { t } = useT();
  if (!flags.length) return null;
  const chip = (f: ProxyExitFlag): { tone: string; label: string; hint: string } => {
    switch (f.kind) {
      case 'stale': return f.at
        ? { tone: 'warn', label: t('fleetProxyFlagStale'), hint: t('fleetProxyFlagStaleHint', { ago: agoLabel(t, f.at, now) }) }
        : { tone: 'warn', label: t('fleetProxyFlagNever'), hint: t('fleetProxyFlagNeverHint') };
      case 'failing': return { tone: 'neg', label: t('fleetProxyFlagFailing'), hint: t('fleetProxyFlagFailingHint') };
      case 'held': return {
        tone: 'neg', label: t('fleetProxyFlagHeld'),
        hint: t('fleetProxyFlagHeldHint', { slots: f.slots.map(s => `#${s.account_no} ${s.exit_ip}`).join(', ') }),
      };
      case 'zone': return {
        tone: 'warn', label: t('fleetProxyFlagZone'),
        hint: t('fleetProxyFlagZoneHint', { zone: f.zone, slots: f.slots.map(s => `#${s.account_no} ${s.timezone}`).join(', ') }),
      };
      case 'changed': return {
        tone: 'warn', label: t('fleetProxyFlagChanged', { ago: agoLabel(t, f.change.at, now) }),
        hint: t('fleetProxyFlagChangedHint', { from: exitPoint(f.change.from), to: exitPoint(f.change.to) }),
      };
    }
  };
  return (
    <span className="fleet-proxy-flags">
      {flags.map(f => {
        const { tone, label, hint } = chip(f);
        return <span key={f.kind} className={`chip ${tone}`} title={hint}>{label}</span>;
      })}
    </span>
  );
}

/** The day in half-hour buckets, oldest first, each in its worst state. */
function DayStrip({ buckets, now, locale }: { buckets: FleetProxyHealth['buckets']; now: number; locale: string }) {
  const { t } = useT();
  const n = buckets.length;
  return (
    <span className="fleet-proxy-strip" role="img" aria-label={t('fleetColDay')}>
      {buckets.map((b, i) => {
        const time = easternClock(new Date(now - (n - 1 - i) * FLEET_PROXY_BUCKET_MS).toISOString(), locale, now);
        return <i key={i} className={b ? `is-${b}` : undefined}
          title={b ? t('fleetProxyBucket', { time, state: t(STATE_KEY[b]) }) : t('fleetProxyBucketNone', { time })} />;
      })}
    </span>
  );
}
