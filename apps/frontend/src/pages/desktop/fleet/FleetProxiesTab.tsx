import { FB_PROXY_EXHAUSTED_AFTER } from '@recycle-erp/shared';
import { useMemo, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { TableSkeleton } from '../../../components/Skeleton';
import { handleFetchError, showSuccessToast } from '../../../lib/errorToast';
import { poolApi, proxyMarkFor, type FbProxyMark } from '../../../lib/facebookPool';
import {
  FLEET_PROXY_BUCKET_MS, FLEET_PROXY_SLOW_MS, fleetApi,
  fleetExitPointText, type FleetProxy, type FleetProxyHealth, type FleetProxyHealthAnswer, type FleetProxyHealthState, type FleetProxySource,
} from '../../../lib/fleet';
import { useT } from '../../../lib/i18n';
import { hrefFor, onLinkClick } from '../../../lib/route';
import { ProxyExhaustedChip } from '../FleetWorkers';
import { ProxyDialog, RemoveProxyDialog } from './FleetProxies';
import { easternClock } from './fleetBoard';
import { proxyCrowding, proxyExitFlags, type ProxyExitFlag } from './proxyRules';
import { agoLabel, Clock, EmptyRow, Legend, UnavailableCard, useFleetMirror, useFleetPoll, WorkerLink } from './shared';

// ─── Proxies ──────────────────────────────────────────────────────────────────
// Every proxy port the fleet browses through: the ERP's list, and the ports
// the homelab workers dial (rs_console checks those, since it holds their
// logins). The backend checks each through itself every five minutes and
// keeps the answers, so a row says how the port answers now and how it did
// over the day. The ERP's own rows are also where that list is edited; the
// homelab's ports belong to rs_console and stay read-only here.

// Exhausted is the pool's mark on a port, not a health check's answer, and a port
// can be both up and exhausted; the legend filters by either.
const STATES = ['up', 'degraded', 'down', 'unchecked', 'exhausted', 'ipUsedUp'] as const;
type Bucket = (typeof STATES)[number];
export const STATE_CHIP: Record<FleetProxyHealthState, string> = { up: 'chip pos', degraded: 'chip warn', down: 'chip neg', unchecked: 'chip muted' };
export const STATE_KEY: Record<Bucket | 'all', string> = {
  all: 'fleetSegAll', up: 'fleetProxyUp', degraded: 'fleetProxyDegraded', down: 'fleetProxyDown', unchecked: 'fleetProxyUnchecked', exhausted: 'fbcProxyExhausted',
  ipUsedUp: 'fleetIpUsedUp',
};
// What each filter means, on hover: the states are the health round's, the
// last two are rules about the exit IP.
const STATE_HINT: Record<Bucket | 'all', string> = {
  all: 'fleetProxyHintAll', up: 'fleetProxyHintUp', degraded: 'fleetProxyHintDegraded', down: 'fleetProxyHintDown',
  unchecked: 'fleetProxyHintUnchecked', exhausted: 'fleetProxyHintExhausted', ipUsedUp: 'fleetProxyHintIpUsedUp',
};
const STATE_DOT: Record<Bucket | 'all', string> = {
  all: 'fleet-dot-all', up: 'fleet-dot-pos', degraded: 'fleet-dot-warn', down: 'fleet-dot-neg', unchecked: 'fleet-dot-all', exhausted: 'fleet-dot-neg',
  ipUsedUp: 'fleet-dot-neg',
};
const SOURCE_KEY: Record<FleetProxySource, string> = { erp: 'fleetProxySourceErp', coordinator: 'fleetProxySourceCoordinator' };
// Down first: the row that needs a hand is the one to see.
const STATE_ORDER: Record<FleetProxyHealthState, number> = { down: 0, degraded: 1, unchecked: 2, up: 3 };

type Data = { health: FleetProxyHealthAnswer; marks: FbProxyMark[] | null; proxies: FleetProxy[]; limit: number; ipLimit: number };
/** The ERP's proxy list behind the rows, for the Used by load and the edit actions. */
type Editing = { proxies: readonly FleetProxy[]; limit: number; ipLimit: number; onEdit?: (p: FleetProxy) => void; onRemove?: (p: FleetProxy) => void };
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
  ]).then(([health, marks, proxies, settings]) => ({
    health, marks, proxies, limit: settings?.max_accounts_per_proxy ?? DEFAULT_LIMIT, ipLimit: settings?.max_accounts_per_ip ?? 0,
  })));
  const [busy, setBusy] = useState<number | 'all' | null>(null);
  const [filter, setFilter] = useState<Filter>({ state: 'all', source: '', q: '' });
  const [editing, setEditing] = useState<FleetProxy | 'new' | null>(null);
  const [removing, setRemoving] = useState<FleetProxy | null>(null);

  if (data === 'unavailable') return <UnavailableCard text={t('fleetNotServed')} />;
  const health = data?.health;
  const rows = health?.proxies ?? [];
  const count = (s: FleetProxyHealthState) => rows.filter(p => p.state === s).length;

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
            ? t('fleetProxiesLede', { n: rows.length, up: count('up'), degraded: count('degraded'), down: count('down'), ago: agoLabel(t, health.round_at) })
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
              editing={{ proxies: data.proxies, limit: data.limit, ipLimit: data.ipLimit, ...(mirror ? {} : { onEdit: setEditing, onRemove: setRemoving }) }} />}
      </section>
      {editing && (
        <ProxyDialog proxy={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
          onDone={() => { setEditing(null); reload(); }} />
      )}
      {removing && (
        <RemoveProxyDialog proxy={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); reload(); }} />
      )}
    </div>
  );
}

export function ProxiesHealthTable({ rows, marks, filter, onFilter, busy, onCheck, editing, now = Date.now() }: {
  rows: readonly FleetProxyHealth[]; marks: readonly FbProxyMark[] | null; filter: Filter; onFilter: (f: Filter) => void;
  // Without one the rows carry no check button: a mirror's checks are prod's.
  busy: number | 'all' | null; onCheck?: (id?: number) => void; editing?: Editing; now?: number;
}) {
  const { t, locale } = useT();
  const counts = useMemo(() => {
    const out = { all: rows.length, up: 0, degraded: 0, down: 0, unchecked: 0, exhausted: 0, ipUsedUp: 0 };
    for (const p of rows) {
      out[p.state] += 1;
      if (p.ip_used_up) out.ipUsedUp += 1;
      if (proxyMarkFor(marks, { proxy: { url: p.exit } })?.exhausted) out.exhausted += 1;
    }
    return out;
  }, [rows, marks]);
  const sources = useMemo(() => [...new Set(rows.map(p => p.source))], [rows]);
  const shown = useMemo(() => rows
    .filter(p => (filter.state === 'all' || p.state === filter.state
        || (filter.state === 'exhausted' && proxyMarkFor(marks, { proxy: { url: p.exit } })?.exhausted)
        || (filter.state === 'ipUsedUp' && p.ip_used_up))
      && (!filter.source || p.source === filter.source) && proxyMatches(p, filter.q))
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.source.localeCompare(b.source) || a.exit.localeCompare(b.exit)),
  [rows, marks, filter]);
  const set = (patch: Partial<Filter>) => onFilter({ ...filter, ...patch });
  const cols = 8;

  return (
    <>
      <div className="fp-toolbar fleet-toolbar">
        <Legend buckets={STATES} counts={counts} value={filter.state} onChange={state => set({ state })}
          label={k => t(STATE_KEY[k])} dotClass={k => STATE_DOT[k]}
          hint={k => t(STATE_HINT[k], { s: FLEET_PROXY_SLOW_MS / 1000, max: FB_PROXY_EXHAUSTED_AFTER, ipMax: editing?.ipLimit ?? 0 })} />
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
            {shown.map(p => {
              const mark = proxyMarkFor(marks, { proxy: { url: p.exit } });
              const last = p.last;
              const where = last ? [last.city, last.region, last.country].filter(Boolean).join(', ') : '';
              const rowBusy = busy === 'all' || (p.proxy_id !== null && busy === p.proxy_id);
              const own = p.proxy_id === null ? undefined : editing?.proxies.find(x => x.id === p.proxy_id);
              const load = own ? own.exit_load : 0;
              const users = p.load_ip ? p.exit_load : 0;
              const crowding = proxyCrowding(users);
              const crowdReason = crowding && t(crowding === 'over' ? 'fleetProxyCrowdOver' : 'fleetProxyCrowdWarn', { n: users, ip: p.load_ip ?? '' });
              return (
                <tr key={`${p.source}:${p.proxy_id ?? p.exit}`}>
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
                        {mark?.exhausted && <> <ProxyExhaustedChip mark={mark} /></>}
                        {p.ip_used_up && <> <a className="chip neg" href={hrefFor('/fleet/ips')} onClick={onLinkClick('/fleet/ips')}
                          title={t('fleetIpUsedUpHint', { ip: p.load_ip ?? '', n: p.ip_used, max: editing?.ipLimit ?? 0 })}>{t('fleetIpUsedUp')}</a></>}
                      </span>
                      {!p.ip_used_up && p.load_ip && editing && editing.ipLimit > 0 && p.ip_used > 0 && (
                        <small className={p.ip_used >= editing.ipLimit - 1 ? 'fp-warn' : 'fp-muted'} title={t('fleetIpUsedOfHint', { max: editing.ipLimit })}>
                          {t('fleetIpUsedOf', { n: p.ip_used, max: editing.ipLimit })}
                        </small>
                      )}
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
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

const exitPoint = fleetExitPointText;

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
