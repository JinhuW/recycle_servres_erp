import { Fragment, useMemo, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { Modal } from '../../../components/Modal';
import { TableSkeleton } from '../../../components/Skeleton';
import { handleFetchError, showSuccessToast } from '../../../lib/errorToast';
import { fleetApi, type FleetIpUsage, type FleetIpUsageAnswer } from '../../../lib/fleet';
import { useT } from '../../../lib/i18n';
import { fleetTabPath, hrefFor, onLinkClick } from '../../../lib/route';
import { ipMatches, ipStatus, type IpStatus } from './proxyRules';
import { agoLabel, Clock, ConfirmDialogBody, EmptyRow, Legend, UnavailableCard, useFleetMirror, useFleetPoll } from './shared';

// ─── Exit IPs ─────────────────────────────────────────────────────────────────
// Every IP the fleet's ports exit from, or an account was seen on, with every
// account that has used it. Facebook grows suspicious of an IP many accounts
// sign in from, so one that has carried max_accounts_per_ip of them takes no
// new account (fleet/ipUsage.ts) until a manager marks it reusable here or its
// port moves to another IP. The limit is on the Settings tab.

const BUCKETS = ['usedUp', 'near', 'ok'] as const;
const STATUS_KEY: Record<IpStatus | 'all', string> = { all: 'fleetSegAll', usedUp: 'fleetIpUsedUp', near: 'fleetIpNear', ok: 'fleetIpOk' };
const STATUS_HINT: Record<IpStatus | 'all', string> = {
  all: 'fleetIpHintAll', usedUp: 'fleetIpHintUsedUp', near: 'fleetIpHintNear', ok: 'fleetIpHintOk',
};
const STATUS_DOT: Record<IpStatus | 'all', string> = { all: 'fleet-dot-all', usedUp: 'fleet-dot-neg', near: 'fleet-dot-warn', ok: 'fleet-dot-pos' };
const STATUS_CHIP: Record<IpStatus, string> = { usedUp: 'chip neg', near: 'chip warn', ok: 'chip pos' };

type Filter = { status: IpStatus | 'all'; q: string };

export function FleetIpsTab() {
  const { t } = useT();
  const mirror = useFleetMirror();
  const { data, reload } = useFleetPoll<FleetIpUsageAnswer>(() => fleetApi.ips());
  const [filter, setFilter] = useState<Filter>({ status: 'all', q: '' });
  const [reusing, setReusing] = useState<FleetIpUsage | null>(null);

  if (data === 'unavailable') return <UnavailableCard text={t('fleetNotServed')} />;
  const usedUp = data ? data.ips.filter(u => u.used_up).length : 0;
  const settings = fleetTabPath('settings');

  return (
    <div className="fp-pool">
      <div className="fleet-tab-head">
        <p className="fleet-lede">
          {data && (data.limit > 0
            ? t('fleetIpsLede', { n: data.ips.length, usedUp, max: data.limit })
            : t('fleetIpsLedeOff', { n: data.ips.length }))}
        </p>
        <div className="page-actions">
          <a className="btn" href={hrefFor(settings)} onClick={onLinkClick(settings)} title={t('fleetIpsLimitHint')}>
            <Icon name="settings" size={14} />{data && data.limit > 0 ? t('fleetIpsLimit', { max: data.limit }) : t('fleetIpsLimitOff')}
          </a>
        </div>
      </div>
      <section className="card fleet-card" aria-label={t('fleetIpsTitle')}>
        {data === null ? <TableSkeleton rows={6} cols={7} />
          : <IpsTable ips={data.ips} filter={filter} onFilter={setFilter} onReuse={mirror ? undefined : setReusing} />}
      </section>
      {reusing && (
        <ReusableDialog usage={reusing} onClose={() => setReusing(null)} onDone={() => { setReusing(null); reload(); }} />
      )}
    </div>
  );
}

export function IpsTable({ ips, filter, onFilter, onReuse, now = Date.now() }: {
  ips: readonly FleetIpUsage[]; filter: Filter; onFilter: (f: Filter) => void;
  // Without one the rows carry no Mark reusable: a mirror's IPs are prod's.
  onReuse?: (u: FleetIpUsage) => void; now?: number;
}) {
  const { t } = useT();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const counts = useMemo(() => {
    const out = { all: ips.length, usedUp: 0, near: 0, ok: 0 };
    for (const u of ips) out[ipStatus(u)] += 1;
    return out;
  }, [ips]);
  const shown = useMemo(() => ips.filter(u => (filter.status === 'all' || ipStatus(u) === filter.status) && ipMatches(u, filter.q)), [ips, filter]);
  const set = (patch: Partial<Filter>) => onFilter({ ...filter, ...patch });
  const toggle = (ip: string) => setOpen(o => {
    const next = new Set(o);
    if (!next.delete(ip)) next.add(ip);
    return next;
  });
  const cols = 7;
  const limit = ips[0]?.limit ?? 0;

  return (
    <>
      <div className="fp-toolbar fleet-toolbar">
        <Legend buckets={BUCKETS} counts={counts} value={filter.status} onChange={status => set({ status })}
          label={k => t(STATUS_KEY[k])} dotClass={k => STATUS_DOT[k]} hint={k => t(STATUS_HINT[k], { max: limit })} />
        <label className="toolbar-search">
          <Icon name="search" size={14} />
          <input className="input" type="search" value={filter.q} autoComplete="off" placeholder={t('fleetSearchIps')}
            aria-label={t('fleetSearchIps')} onChange={e => set({ q: e.target.value })} />
        </label>
      </div>
      <div className="fp-table-wrap fleet-table-cap fleet-table-tall">
        <table className="fp-table fleet-table fleet-ips">
          <thead>
            <tr>
              <th aria-label={t('fleetIpUnfold')} />
              <th>{t('fleetColExitIp')}</th>
              <th>{t('fleetColPortsNow')}</th>
              <th title={t('fleetColAccountsUsedHint')}>{t('fleetColAccountsUsed')}</th>
              <th>{t('fleetColStatus')}</th>
              <th>{t('fleetColLastReset')}</th>
              <th aria-label={t('fleetColActions')} />
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && <EmptyRow cols={cols}>{ips.length === 0 ? t('fleetIpsNone') : t('fleetIpsNoMatch')}</EmptyRow>}
            {shown.map(u => {
              const status = ipStatus(u);
              const unfolded = open.has(u.ip);
              const where = [u.city, u.region, u.country].filter(Boolean).join(', ');
              const pct = u.limit > 0 ? Math.min(100, Math.round((u.used / u.limit) * 100)) : 0;
              return (
                <Fragment key={u.ip}>
                  <tr className={unfolded ? 'is-open' : undefined}>
                    <td>
                      <button type="button" className="btn ghost icon sm" onClick={() => toggle(u.ip)} aria-expanded={unfolded}
                        aria-label={t('fleetIpUnfold')} title={t('fleetIpUnfold')} disabled={u.accounts.length === 0 && u.reserved.length === 0}>
                        <Icon name={unfolded ? 'chevronDown' : 'chevronRight'} size={13} />
                      </button>
                    </td>
                    <td>
                      <span className="fp-holder">
                        <span className="mono" title={u.org ?? undefined}>{u.ip}</span>
                        <small>{where || '—'}</small>
                      </span>
                    </td>
                    <td>
                      {u.ports.length === 0 ? <span className="fp-muted" title={t('fleetIpNoPortHint')}>{t('fleetIpNoPort')}</span> : (
                        <span className="fp-holder">
                          {u.ports.map(p => (
                            <span key={`${p.source}:${p.proxy_id ?? p.exit}`}>
                              {p.label ?? <span className="mono">{portName(p.exit)}</span>}
                              {p.source === 'coordinator' && <> <span className="chip muted">{t('fleetProxySourceCoordinator')}</span></>}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td>
                      <span className="fleet-ip-used">
                        <b className="mono">{u.limit > 0 ? t('fleetIpUsedCount', { n: u.used, max: u.limit }) : u.used}</b>
                        {u.limit > 0 && <span className={`fleet-ip-meter is-${status}`} role="img" aria-label={t('fleetIpUsedCount', { n: u.used, max: u.limit })}>
                          <i style={{ width: `${pct}%` }} />
                        </span>}
                        {u.reserved.length > 0 && <small className="fp-muted" title={t('fleetIpReservedHint')}>
                          {t('fleetIpReserved', { n: u.reserved.length })}
                        </small>}
                      </span>
                    </td>
                    <td><span className={STATUS_CHIP[status]} title={t(STATUS_HINT[status], { max: u.limit })}>{t(STATUS_KEY[status])}</span></td>
                    <td>
                      {u.reset_at ? (
                        <span className="fp-holder">
                          <span title={u.reset_at}>{agoLabel(t, u.reset_at, now)}</span>
                          {u.reset_by && <small>{t('fleetIpResetBy', { name: u.reset_by })}</small>}
                        </span>
                      ) : <span className="fp-muted">{t('fleetIpNeverReset')}</span>}
                    </td>
                    <td className="fleet-row-actions">
                      {onReuse && u.used > 0 && (
                        <button type="button" className={`btn sm${u.used_up ? ' primary' : ''}`} onClick={() => onReuse(u)}
                          title={t('fleetIpReusableHint')}>
                          <Icon name="refresh" size={13} />{t('fleetIpReusable')}
                        </button>
                      )}
                    </td>
                  </tr>
                  {unfolded && (
                    <tr className="fleet-ip-accounts-row">
                      <td />
                      <td colSpan={cols - 1}><IpAccounts usage={u} now={now} /></td>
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

/** `host:port` of a `scheme://host:port` exit. */
const portName = (exit: string): string => exit.replace(/^[a-z0-9]+:\/\//i, '');

/** Every account the IP has carried, newest first, and the slots still to sign in there. */
export function IpAccounts({ usage, now }: { usage: FleetIpUsage; now: number }) {
  const { t } = useT();
  return (
    <table className="fp-table fleet-table fleet-ip-accounts">
      <thead>
        <tr>
          <th>{t('fleetColAccount')}</th>
          <th>{t('fleetColFirstSeen')}</th>
          <th>{t('fleetColLastSeen')}</th>
          <th>{t('fleetColVia')}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {usage.reserved.map(no => (
          <tr key={`r${no}`}>
            <td>{t('fleetAccountN', { no })}</td>
            <td colSpan={3} className="fp-muted">{t('fleetIpNotSignedIn')}</td>
            <td><span className="chip muted" title={t('fleetIpReservedHint')}>{t('fleetIpWaiting')}</span></td>
          </tr>
        ))}
        {usage.accounts.map(a => (
          <tr key={a.account_no} className={a.before_reset ? 'fp-muted' : undefined}>
            <td>
              <span className="fp-holder">
                <span>{t('fleetAccountN', { no: a.account_no })}</span>
                <small className="mono">{a.uid}</small>
              </span>
            </td>
            <td><Clock at={a.first_seen_at} now={now} /></td>
            <td><Clock at={a.last_seen_at} now={now} /></td>
            <td className="mono">{a.proxy_url ? portName(a.proxy_url) : '—'}</td>
            <td>
              {a.on_now && <span className="chip pos" title={t('fleetIpOnNowHint')}>{t('fleetIpOnNow')}</span>}
              {a.before_reset && <span className="chip muted" title={t('fleetIpBeforeResetHint')}>{t('fleetIpBeforeReset')}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReusableDialog({ usage, onClose, onDone }: { usage: FleetIpUsage; onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const onNow = usage.accounts.filter(a => a.on_now).length + usage.reserved.length;
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await fleetApi.markIpReusable(usage.ip);
      showSuccessToast(t('fleetIpReusableDone', { ip: usage.ip }));
      onDone();
    } catch (e) {
      handleFetchError(e);
      setBusy(false);
    }
  };
  return (
    <Modal onClose={() => { if (!busy) onClose(); }} shellStyle={{ maxWidth: 480 }}>
      <ConfirmDialogBody title={t('fleetIpReusableTitle', { ip: usage.ip })} confirm={t('fleetIpReusable')} busy={busy}
        onClose={onClose} onConfirm={confirm}
        body={<>
          <p>{t('fleetIpReusableBody', { n: usage.used })}</p>
          {onNow > 0 && <p className="fp-warn">{t('fleetIpReusableStill', { n: onNow })}</p>}
        </>} />
    </Modal>
  );
}
