import { useMemo, useState, type ReactNode } from 'react';
import { FB_POOL_SECRET_FIELDS, type FbPoolSecretField, type FbReportReason } from '@recycle-erp/shared';
import { Icon } from '../../components/Icon';
import { ApiError } from '../../lib/api';
import type { Challenge, FleetDoc } from '../../lib/coordinator';
import { handleFetchError, showWarnToast } from '../../lib/errorToast';
import {
  activityKey,
  DAY,
  nextPoolAccount,
  POOL_LIMIT,
  POOL_STATUSES,
  poolApi,
  poolUpdateBody,
  poolTotp,
  REPORT_REASON_KEYS,
  type PoolAccount,
  type PoolDraft,
  type PoolSnapshot,
  type PoolStatus,
} from '../../lib/facebookPool';
import type { FleetSlot, FleetWorker } from '../../lib/fleet';
import { fleetStatus, parkedWorkers, vaultAccountIdFor, whoIs } from '../../lib/fleetView';
import { relTime } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { fleetWorkerPath, hrefFor, onLinkClick } from '../../lib/route';
import { useEffectiveUser } from '../../lib/tweaks';
import { AccountEditor } from './accountPool/AccountEditor';
import { AccountImport } from './accountPool/AccountImport';
import { CookieLabel, PoolCode, STATUS_KEYS, StatusChip } from './accountPool/shared';
import { isQuarantined, leaseLive } from './fleet/fleetBoard';
import { fleetRows, healthyAccountNos } from './fleet/fleetRows';
import { fleetRowAction } from './fleet/proxyRules';
import { AddToFleetDialog, RemoveFromFleetDialog, useFleetProxies } from './fleet/FleetProxies';
import { ReleaseQuarantineButton, UnparkDialog, useFleetMirror, workerStateLabel } from './fleet/shared';
import { STATUS_KEY, StatusChip as WorkerStatusChip, statusNote } from './FleetWorkers';
import '../../styles/facebookPool.css';

const fmtDateTimeShort = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

type Props = {
  snapshot: PoolSnapshot;
  onSnapshot: (snapshot: PoolSnapshot) => void;
  showToast?: (message: string, kind?: 'success' | 'error') => void;
  // Managers only, and null until (or unless) the coordinator answers.
  fleet?: FleetDoc | null;
  challenges?: Challenge[] | null;
  // Managers only: the ERP fleet's slots, for the Runs on column and its
  // Unpark and Release quarantine.
  slots?: FleetSlot[] | null;
  // Managers only: the ERP fleet's workers, for the Healthy filter.
  fleetWorkers?: FleetWorker[] | null;
  onSlotsChanged?: () => void;
};
// Refusals the API names with one of the page's own keys read as a warning,
// not as the blocking error dialog: the pool moved under the user, that's all.
const KNOWN_REFUSALS = new Set([
  'fpAtLimit', 'fpDuplicate', 'fpTakenElsewhere', 'fpNotTaken', 'fpWorkerTaken', 'fpNoPassword', 'fpAssignRetired', 'fpAssignHeld', 'fpCookieStale',
]);
const isSecretField = (field: string): field is FbPoolSecretField =>
  (FB_POOL_SECRET_FIELDS as readonly string[]).includes(field);
// The manager table's columns: header label key and the value each one sorts
// by. Cookie sorts by freshness (cookieAt), which is what its cell shows.
const COLUMNS: { key: string; sort: (a: PoolAccount) => string | number }[] = [
  { key: 'fpNo', sort: (a) => a.no },
  { key: 'fpUid', sort: (a) => a.uid },
  { key: 'fpStatus', sort: (a) => a.status },
  // A fleet account's holder is its worker, ERP or coordinator, so the
  // column sorts by it.
  { key: 'fpRunsOn', sort: (a) => a.holder ?? '' },
  { key: 'fpHolder', sort: (a) => a.holder ?? '' },
  { key: 'fpPassword', sort: (a) => a.password },
  { key: 'fpCode', sort: (a) => a.totp },
  { key: 'fpEmail', sort: (a) => a.email },
  { key: 'fpEmailPassword', sort: (a) => a.emailPassword },
  { key: 'fpRecovery', sort: (a) => a.recovery },
  { key: 'fpCookie', sort: (a) => a.cookieAt ?? 0 },
  { key: 'fpNotes', sort: (a) => a.note },
];
// Empty values sink to the bottom in either direction, so blank holders and
// notes never crowd the top.
const compareBy = (sort: (a: PoolAccount) => string | number, dir: 'asc' | 'desc') => {
  const sign = dir === 'asc' ? 1 : -1;
  return (a: PoolAccount, b: PoolAccount) => {
    const x = sort(a);
    const y = sort(b);
    const xBlank = x === '' || x === 0;
    const yBlank = y === '' || y === 0;
    if (xBlank !== yBlank) return xBlank ? 1 : -1;
    const cmp =
      typeof x === 'number' && typeof y === 'number'
        ? x - y
        : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
    return sign * cmp;
  };
};
export function FacebookAccountPool({ snapshot, onSnapshot, showToast, fleet = null, challenges = null, slots = null, fleetWorkers = null, onSlotsChanged }: Props) {
  const { t, locale } = useT();
  const user = useEffectiveUser()!;
  const manager = user.role === 'manager';
  const { accounts, activity } = snapshot;
  const [busy, setBusy] = useState(false);
  // Every write answers with the whole pool; a refusal with a known code is a
  // warning toast, anything else is the usual error dialog.
  const run = async (
    request: Promise<PoolSnapshot>,
    toast?: string | ((s: PoolSnapshot) => string),
  ): Promise<PoolSnapshot | null> => {
    setBusy(true);
    try {
      const next = await request;
      onSnapshot(next);
      if (toast) showToast?.(typeof toast === 'function' ? toast(next) : toast);
      return next;
    } catch (err) {
      const code = err instanceof ApiError ? (err.body as { code?: string } | undefined)?.code : undefined;
      if (err instanceof ApiError && err.status === 409 && code && KNOWN_REFUSALS.has(code)) {
        showWarnToast(t(code));
        void poolApi.snapshot().then(onSnapshot).catch(() => undefined);
      } else handleFetchError(err);
      return null;
    } finally {
      setBusy(false);
    }
  };
  const audit = (no: number, kind: 'copied' | 'revealed', field: FbPoolSecretField) =>
    void poolApi.event(no, kind, field).catch(() => undefined);
  // Opens on every account: a status filter that starts pressed hid the whole
  // pool whenever that status was empty.
  const [filter, setFilter] = useState<PoolStatus | 'all' | 'healthy'>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ col: number; dir: 'asc' | 'desc' }>({ col: 0, dir: 'asc' });
  const sortBy = (col: number) =>
    setSort((s) => (s.col === col ? { col, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { col, dir: 'asc' }));
  const [editor, setEditor] = useState<PoolAccount | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const [reporting, setReporting] = useState<number | null>(null);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [unparking, setUnparking] = useState<FleetSlot | null>(null);
  const [addingToFleet, setAddingToFleet] = useState<number | null>(null);
  const [removingFromFleet, setRemovingFromFleet] = useState<FleetSlot | null>(null);
  // The ERP fleet's proxies, once its slots answered: without the fleet API
  // there is nothing to add an account to.
  const fleetProxies = useFleetProxies(manager && slots !== null);
  // The pool is this ERP's own, but its fleet buttons write to /api/fleet,
  // which a mirror refuses.
  const fleetMirror = useFleetMirror(manager);
  const fleetChanged = () => {
    void poolApi.snapshot().then(onSnapshot).catch(() => undefined);
    onSlotsChanged?.();
    fleetProxies.reload();
  };
  const workers = useMemo(() => new Map((fleet?.workers ?? []).map((w) => [w.worker_id, w])), [fleet]);
  const slotsByNo = useMemo(() => new Map((slots ?? []).map((s) => [s.account_no, s])), [slots]);
  const parked = useMemo(() => parkedWorkers(challenges), [challenges]);
  // Judged by the Fleet tab's own rows, and counted as the accounts the filter
  // lists: a healthy worker on a login the pool doesn't hold is a Fleet tab row
  // and no account here. Null until the fleet answers: Healthy then shows
  // everything rather than nothing.
  const healthy = useMemo(() => {
    if (slots === null || fleetWorkers === null) return null;
    const rows = fleetRows({ slots, workers: fleetWorkers, release: null, coordinator: fleet, challenges, pool: accounts });
    const nos = healthyAccountNos(rows);
    return { nos, count: accounts.filter((a) => nos.has(a.no)).length };
  }, [slots, fleetWorkers, fleet, challenges, accounts]);
  const shown = filter === 'healthy' && !healthy ? 'all' : filter;
  const workerOf = (a: PoolAccount) =>
    a.status === 'fleet' && a.holder ? workers.get(a.holder) : undefined;
  const toggleReveal = (no: number, field: 'password' | 'emailPassword') => {
    const key = `${no}:${field}`;
    const shown = revealed.has(key);
    setRevealed((prev) => {
      const next = new Set(prev);
      shown ? next.delete(key) : next.add(key);
      return next;
    });
    if (!shown) audit(no, 'revealed', field);
  };
  const ago = (at: number) => relTime(new Date(at).toISOString(), locale);
  // Picking a worker is only a label until its login reaches the worker; this
  // writes it into the worker's vault and queues Re-login.
  const sendLogin = (no: number, workerId: string) => {
    const w = workers.get(workerId);
    return run(
      poolApi.assign(no, workerId, w ? vaultAccountIdFor(w) : undefined),
      t('fpAssignedToast', { n: no, id: workerId }),
    );
  };
  const save = async (draft: PoolDraft) => {
    if (!manager || busy) return;
    const original = editor === 'new' ? null : editor;
    const saved = await (original
      ? run(poolApi.update(original.no, poolUpdateBody(original, draft)), t('fpSaved', { n: original.no }))
      : run(poolApi.create(draft, t('fpManualBatch')), (s) =>
          t('fpSaved', { n: s.accounts.find((a) => a.uid === draft.uid)?.no ?? '' }),
        ));
    if (!saved) return;
    setEditor(null);
    const no = original?.no ?? saved.accounts.find((a) => a.uid === draft.uid)?.no;
    const moved = !(original?.status === 'fleet' && original.holder === draft.holder);
    if (fleet && no !== undefined && draft.status === 'fleet' && draft.holder && moved) {
      await sendLogin(no, draft.holder);
    }
  };
  const mine = accounts.filter((a) => a.status === 'taken' && a.holderId === user.id);
  const chosen =
    accounts.find((a) => a.no === picked && a.status === 'available') ?? nextPoolAccount(accounts);
  const take = async (no: number) => {
    if (busy) return;
    if (await run(poolApi.take(no), t('fpTakenToast', { n: no }))) setPicked(null);
  };
  const clearReveals = (no: number) =>
    setRevealed((prev) => new Set([...prev].filter((key) => !key.startsWith(`${no}:`))));
  const copy = async (
    a: PoolAccount,
    field: 'uid' | 'password' | 'email' | 'emailPassword' | 'recovery' | 'cookie' | 'totp' | 'note',
    label: string,
  ) => {
    const value = field === 'totp' ? await poolTotp(a.totp) : a[field];
    if (!value) {
      // A key that decodes but yields no code: crypto.subtle is missing, which
      // is an http page. Say so rather than copy nothing in silence.
      if (field === 'totp' && a.totp) showToast?.(t('fpCodeUnavailable'), 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      showToast?.(t('fpCopied', { field: t(label) }));
      if (isSecretField(field)) audit(a.no, 'copied', field);
    } catch {
      showToast?.(t('fpCopyFailed'), 'error');
    }
  };
  // Managers read the legend and the table; the rail of tags stays only as the
  // purchaser's picker, the one way to take a particular account.
  const rack = () => (
    <section className="fp-rack" aria-label={t('fpRack')}>
      <div className="fp-legend" role="group" aria-label={t('fpRack')}>
        {manager && (
          <button
            type="button"
            className="fp-legend-item fp-all"
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            <i className="fp-dot" />
            <span>{t('fpAll')}</span>
            <b>{accounts.length}</b>
          </button>
        )}
        {manager && healthy && (
          <button
            type="button"
            className="fp-legend-item fp-healthy"
            title={t('fpHealthyHint')}
            aria-pressed={filter === 'healthy'}
            onClick={() => setFilter((f) => (f === 'healthy' ? 'all' : 'healthy'))}
          >
            <i className="fp-dot" />
            <span>{t('fpHealthy')}</span>
            <b>{healthy.count}</b>
          </button>
        )}
        {POOL_STATUSES.map((status) => (
          <button
            key={status}
            type="button"
            className={`fp-legend-item fp-${status}`}
            disabled={!manager}
            aria-pressed={manager ? filter === status : undefined}
            onClick={() => setFilter((f) => (f === status ? 'all' : status))}
          >
            <i className="fp-dot" />
            <span>{t(STATUS_KEYS[status])}</span>
            <b>{accounts.filter((a) => a.status === status).length}</b>
          </button>
        ))}
      </div>
      {!manager && <div className="fp-rail">
        {accounts.map((a) => {
          const name =
            a.status === 'taken' || a.status === 'fleet'
              ? a.holder
              : a.status === 'problem'
                ? '!'
                : '';
          const title = `#${a.no} · ${t(STATUS_KEYS[a.status])}${a.holder ? ` · ${a.holder}` : ''}`;
          return (
            <button
              key={a.no}
              type="button"
              title={title}
              aria-label={title}
              className={`fp-tag fp-${a.status} ${a.status !== 'available' ? 'fp-dim' : ''}`}
              disabled={a.status !== 'available'}
              aria-pressed={chosen?.no === a.no}
              onClick={() => setPicked(a.no)}
            >
              <span className="fp-number">{a.no}</span>
              <span className="fp-who">{name}</span>
            </button>
          );
        })}
      </div>}
    </section>
  );
  const visible = accounts
    .filter(
      (a) =>
        (shown === 'all' || (shown === 'healthy' ? !!healthy?.nos.has(a.no) : a.status === shown)) &&
        [a.no, a.uid, a.email, a.recovery, a.note, a.holder, a.batch]
          .join(' ')
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .sort(compareBy(COLUMNS[sort.col].sort, sort.dir));
  const copyButton = (a: PoolAccount, field: Parameters<typeof copy>[1], label: string) => (
    <button
      type="button"
      className="btn ghost icon sm"
      aria-label={t('fpCopy', { field: t(label) })}
      title={t('fpCopy', { field: t(label) })}
      onClick={() => void copy(a, field, label)}
    >
      <Icon name="copy" size={13} />
    </button>
  );
  // In the manager's table the value is the copy button; the editor opens from
  // the row's pencil, so a click meant to copy never opens a dialog.
  const copyCell = (
    a: PoolAccount,
    field: Parameters<typeof copy>[1],
    label: string,
    content: ReactNode = a[field],
    className = '',
  ) => {
    if (!a[field]) return <span className="fp-muted">—</span>;
    return (
      <button
        type="button"
        className={`fp-copy-cell ${className}`}
        aria-label={t('fpCopy', { field: t(label) })}
        title={field === 'note' ? a.note : t('fpCopy', { field: t(label) })}
        onClick={() => void copy(a, field, label)}
      >
        {content}
      </button>
    );
  };
  // A fleet account's status is its worker's.
  const statusCell = (a: PoolAccount) => {
    const w = workerOf(a);
    if (!w) return <StatusChip status={a.status} />;
    const status = fleetStatus(w, parked);
    const note = statusNote(t, w, parked, locale);
    return (
      <span className="fp-holder">
        <span><WorkerStatusChip status={status} /></span>
        {note && <small className={status === 'attention' || status === 'offline' ? 'fp-warn' : ''}>{note}</small>}
      </span>
    );
  };
  // Where the account runs: the ERP's fleet worker that holds its slot, else
  // the coordinator's worker, else why nothing runs it.
  const runsOnCell = (a: PoolAccount) => {
    const slot = slotsByNo.get(a.no);
    if (slot?.worker && slot.worker_id && leaseLive(slot)) {
      const path = fleetWorkerPath(slot.worker_id);
      return (
        <span className="fp-holder">
          <a className="mono" href={hrefFor(path)} onClick={onLinkClick(path)}>{slot.worker_id}</a>
          <small>{slot.worker.state ? workerStateLabel(t, slot.worker.state) : '—'}, {t('fleetEpochN', { n: slot.epoch })}</small>
        </span>
      );
    }
    const w = workerOf(a);
    if (w) {
      const path = fleetWorkerPath(w.worker_id);
      return (
        <span className="fp-holder">
          <a className="mono" href={hrefFor(path)} onClick={onLinkClick(path)}>{w.worker_id}</a>
          <small>{statusNote(t, w, parked, locale) ?? t(STATUS_KEY[fleetStatus(w, parked)])}</small>
        </span>
      );
    }
    if (slot && isQuarantined(slot)) {
      return (
        <span className="fp-holder">
          <span className="fp-muted">{t('fpRunsOnQuarantined')}</span>
          <span><ReleaseQuarantineButton slot={slot} onDone={() => onSlotsChanged?.()} /></span>
        </span>
      );
    }
    if (slot?.parked) {
      return (
        <span className="fp-holder">
          <span className="fp-muted">{t('fpRunsOnParked')}</span>
          {!fleetMirror && <span><button type="button" className="btn sm" onClick={() => setUnparking(slot)}>{t('fleetUnpark')}</button></span>}
        </span>
      );
    }
    if (slot?.rest_until && !leaseLive(slot)) {
      return <span className="fp-muted" title={new Date(slot.rest_until).toLocaleString()}>{t('fpRunsOnResting', { at: fmtDateTimeShort(slot.rest_until) })}</span>;
    }
    if (slot && !leaseLive(slot)) return <span className="fp-muted">{t('fpRunsOnWaiting')}</span>;
    if (a.status === 'taken') return <span className="fp-muted">{t('fpRunsOnManual', { who: a.holder ?? '—' })}</span>;
    return <span className="fp-muted">{t(STATUS_KEYS[a.status]).toLowerCase()}</span>;
  };
  // Into and out of the ERP fleet, from the account's own row.
  const fleetAction = (a: PoolAccount) => {
    if (slots === null || fleetProxies.proxies === null || fleetMirror) return null;
    const action = fleetRowAction(a, slotsByNo.get(a.no));
    if (!action) return null;
    if (action.kind === 'add' || action.kind === 'add-blocked') {
      return (
        <button type="button" className="btn sm" disabled={action.kind === 'add-blocked'}
          title={action.kind === 'add-blocked' ? t('fpAddToFleetNeedsLogin') : undefined} onClick={() => setAddingToFleet(a.no)}>
          <Icon name="plus" size={12} />{t('fpAddToFleet')}
        </button>
      );
    }
    return (
      <button type="button" className="btn sm" disabled={action.kind === 'remove-blocked'}
        title={action.kind === 'remove-blocked' ? t('fpRemoveFromFleetLeased') : undefined} onClick={() => setRemovingFromFleet(action.slot)}>
        {t('fpRemoveFromFleet')}
      </button>
    );
  };
  const holderCell = (a: PoolAccount) => {
    const w = workerOf(a);
    if (w) {
      const path = fleetWorkerPath(w.worker_id);
      return (
        <span className="fp-holder">
          <a
            className="mono"
            href={hrefFor(path)}
            onClick={onLinkClick(path)}
          >
            {w.worker_id}
          </a>
          <small>{whoIs(w).login ?? w.region.name}</small>
        </span>
      );
    }
    return (
      <span className="fp-holder">
        {a.holder ?? '—'}
        {a.status === 'fleet' ? (
          <small>{t('fpWorker')}</small>
        ) : (
          a.since && (
            <small className={Date.now() - a.since > 7 * DAY ? 'fp-warn' : ''}>
              {Date.now() - a.since > 7 * DAY ? t('fpOverdue') : ago(a.since)}
            </small>
          )
        )}
      </span>
    );
  };
  const secretCell = (a: PoolAccount, field: 'password' | 'emailPassword', label: string) => {
    if (!a[field]) return <span className="fp-muted">—</span>;
    const shown = revealed.has(`${a.no}:${field}`);
    const name = t(shown ? 'fpHide' : 'fpShow', { field: t(label) });
    return (
      <span className="fp-row">
        {copyCell(a, field, label, shown ? a[field] : '••••••••', shown ? 'mono' : 'fp-masked')}
        <button
          type="button"
          className="btn ghost icon sm"
          aria-label={name}
          title={name}
          onClick={() => toggleReveal(a.no, field)}
        >
          <Icon name={shown ? 'eyeOff' : 'eye'} size={13} />
        </button>
      </span>
    );
  };
  return (
    <div className="fp-pool">
      {manager ? (
        <>
          {rack()}
          <div className="fp-split fp-pool-split">
            <section className="card fp-accounts" aria-label={t('fpPool')}>
              <div className="fp-toolbar">
                <label className="toolbar-search">
                  <Icon name="search" size={14} />
                  <input
                    className="input"
                    type="search"
                    placeholder={t('fpSearch')}
                    aria-label={t('fpSearch')}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
                {(shown !== 'all' || query) && (
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => {
                      setFilter('all');
                      setQuery('');
                    }}
                  >
                    <Icon name="x" size={12} />
                    {t('fpClear')}
                  </button>
                )}
                <div className="fp-toolbar-actions">
                  <button type="button" className="btn" onClick={() => setImporting(true)}>
                    <Icon name="upload" size={14} />
                    {t('fpImport')}
                  </button>
                  <button type="button" className="btn primary" onClick={() => setEditor('new')}>
                    <Icon name="plus" size={14} />
                    {t('fpAdd')}
                  </button>
                </div>
              </div>
              <div className="fp-table-wrap">
                <table className="fp-table">
                  <thead>
                    <tr>
                      {COLUMNS.map((col, i) => {
                        const active = sort.col === i;
                        return (
                          <th
                            key={col.key}
                            className="fp-th-sort"
                            aria-sort={!active ? undefined : sort.dir === 'asc' ? 'ascending' : 'descending'}
                            title={t('fpSortBy')}
                            onClick={() => sortBy(i)}
                          >
                            {t(col.key)}
                            {active && (
                              <span aria-hidden className="fp-sort-arrow">
                                {sort.dir === 'asc' ? '▲' : '▼'}
                              </span>
                            )}
                          </th>
                        );
                      })}
                      <th aria-label={t('edit')} />
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((a) => (
                      <tr key={a.no}>
                        <td className="fp-row-number">{a.no}</td>
                        <td>{copyCell(a, 'uid', 'fpUid', a.uid, 'mono')}</td>
                        <td>{statusCell(a)}</td>
                        <td>
                          {fleetAction(a) ? (
                            <span className="fp-holder">
                              {runsOnCell(a)}
                              <span>{fleetAction(a)}</span>
                            </span>
                          ) : runsOnCell(a)}
                        </td>
                        <td>{holderCell(a)}</td>
                        <td>{secretCell(a, 'password', 'fpPassword')}</td>
                        <td>{copyCell(a, 'totp', 'fpCode', <PoolCode secret={a.totp} />)}</td>
                        <td>{copyCell(a, 'email', 'fpEmail')}</td>
                        <td>{secretCell(a, 'emailPassword', 'fpEmailPassword')}</td>
                        <td>{copyCell(a, 'recovery', 'fpRecovery', a.recovery, 'fp-muted')}</td>
                        <td>
                          {a.cookie ? (
                            copyCell(a, 'cookie', 'fpCookie', <CookieLabel account={a} />)
                          ) : (
                            <CookieLabel account={a} />
                          )}
                        </td>
                        <td className="fp-note">{copyCell(a, 'note', 'fpNotes')}</td>
                        <td>
                          <button
                            type="button"
                            className="btn ghost icon sm"
                            aria-label={`${t('edit')} #${a.no}`}
                            title={`${t('edit')} #${a.no}`}
                            onClick={() => setEditor(a)}
                          >
                            <Icon name="edit" size={13} />
                          </button>
                        </td>
                      </tr>
                    ))}
                    {!visible.length && (
                      <tr>
                        <td colSpan={COLUMNS.length + 1} className="fp-empty">
                          {accounts.length === 0 ? (
                            <>
                              <p>{t('fpEmptyPool')}</p>
                              <button type="button" className="btn primary sm" onClick={() => setImporting(true)}>
                                <Icon name="upload" size={12} />
                                {t('fpImport')}
                              </button>
                            </>
                          ) : (
                            <>
                              <p>{t('fpNoMatch')}</p>
                              <button
                                type="button"
                                className="btn sm"
                                onClick={() => {
                                  setFilter('all');
                                  setQuery('');
                                }}
                              >
                                {t('fpClear')}
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="fp-table-foot">
                {t('fpResults', { n: visible.length, total: accounts.length })}
              </div>
            </section>
            <aside className="card fp-activity">
              <div className="card-head">
                <h2 className="card-title">{t('fpRecent')}</h2>
                <span className="card-sub">{t('fpActivitySub')}</span>
              </div>
              <ul className="fp-log">
                {activity.slice(0, 8).map((entry, i) => (
                  <li key={i}>
                    <i className={`fp-dot fp-${entry.status}`} />
                    <div>
                      <b>{entry.who}</b> {t(activityKey(entry.action))}
                      {entry.accountNo !== undefined && ` #${entry.accountNo}`}
                      {entry.detail && ` · ${entry.detail}`}
                      <time>{ago(entry.at)}</time>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="card-head fp-rule-head">
                <h2 className="card-title">{t('fpRules')}</h2>
              </div>
              <ul className="fp-rules">
                {['fpRuleLimit', 'fpRuleHeld', 'fpRuleCookie'].map((key) => (
                  <li key={key}>{t(key)}</li>
                ))}
              </ul>
            </aside>
          </div>
        </>
      ) : (
        <>
          <section className="card fp-take">
            <div>
              <h2>{t('fpFree', { n: accounts.filter((a) => a.status === 'available').length })}</h2>
              <p className="fp-take-help">{t('fpTakeHelp')}</p>
              {rack()}
            </div>
            <div className="fp-pick" aria-live="polite">
              {chosen ? (
                <>
                  <div className="fp-row fp-between">
                    <b className="fp-pick-number">#{chosen.no}</b>
                    <span className="fp-muted">
                      {t(picked === chosen.no ? 'fpChoice' : 'fpNext')}
                    </span>
                  </div>
                  <dl>
                    <dt>{t('fpUid')}</dt>
                    <dd className="mono">
                      {chosen.uid.slice(0, 4)}…{chosen.uid.slice(-4)}
                    </dd>
                    <dt>{t('fpEmail')}</dt>
                    <dd>
                      {chosen.email
                        ? chosen.email.slice(0, 2) + '•••@' + chosen.email.split('@')[1]
                        : '—'}
                    </dd>
                    <dt>{t('fpCookie')}</dt>
                    <dd>
                      <CookieLabel account={chosen} />
                    </dd>
                    <dt>{t('fpInPool')}</dt>
                    <dd>{t('fpDays', { n: Math.floor((Date.now() - chosen.addedAt) / DAY) })}</dd>
                    <dt>{t('fpNotes')}</dt>
                    <dd>{chosen.note || '—'}</dd>
                  </dl>
                  <button
                    type="button"
                    className="btn fp-accent-button"
                    disabled={mine.length >= POOL_LIMIT}
                    onClick={() => take(chosen.no)}
                  >
                    <Icon name="key" size={14} />
                    {t('fpTake', { n: chosen.no })}
                  </button>
                  {mine.length >= POOL_LIMIT ? (
                    <small className="fp-warn">{t('fpAtLimit')}</small>
                  ) : (
                    picked !== null && (
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => setPicked(null)}
                      >
                        {t('fpUseNext')}
                      </button>
                    )
                  )}
                </>
              ) : (
                <p className="fp-muted">{t('fpEmptyRack')}</p>
              )}
            </div>
          </section>
          <section>
            <div className="fp-row fp-mine-heading">
              <h2>{t('fpYourAccounts')}</h2>
              <span className="fp-muted">{t('fpLimitCount', { n: mine.length })}</span>
            </div>
            {!mine.length ? (
              <div className="fp-empty-mine">{t('fpEmptyMine')}</div>
            ) : (
              <div className="fp-mine">
                {mine.map((a) => (
                  <article key={a.no} className="fp-credential">
                    <div className="fp-stub">
                      <b>{a.no}</b>
                      <small>{a.since && ago(a.since)}</small>
                    </div>
                    <div className="fp-credential-main">
                      <div className="fp-credential-head">
                        <b className="mono">{a.uid}</b>
                        <small>{a.batch}</small>
                      </div>
                      <div className="fp-code-band">
                        <PoolCode secret={a.totp} large />
                        <small>
                          {t('fpCode')}
                          <br />
                          <span className="fp-muted">{t('fpCodeHelp')}</span>
                        </small>
                        {copyButton(a, 'totp', 'fpCode')}
                      </div>
                      <dl className="fp-fields">
                        {(
                          [
                            'uid',
                            'password',
                            'email',
                            'emailPassword',
                            'recovery',
                            'cookie',
                            'note',
                          ] as const
                        ).map((field, i) => {
                          const label = [
                            'fpUid',
                            'fpPassword',
                            'fpEmail',
                            'fpEmailPassword',
                            'fpRecovery',
                            'fpCookie',
                            'fpNotes',
                          ][i];
                          const secret = field === 'password' || field === 'emailPassword';
                          const shown = revealed.has(`${a.no}:${field}`);
                          return (
                            <div key={field}>
                              <dt>{t(label)}</dt>
                              <dd title={!secret ? a[field] : undefined}>
                                {field === 'cookie' ? (
                                  <CookieLabel account={a} />
                                ) : (
                                  <span
                                    className={
                                      secret && !shown
                                        ? 'fp-masked'
                                        : field === 'note'
                                          ? 'fp-muted'
                                          : 'mono'
                                    }
                                  >
                                    {secret && !shown ? '••••••••••' : a[field] || '—'}
                                  </span>
                                )}
                              </dd>
                              <span className="fp-row">
                                {secret && (
                                  <button
                                    type="button"
                                    className="btn ghost icon sm"
                                    aria-label={t(shown ? 'fpHide' : 'fpShow', { field: t(label) })}
                                    onClick={() => toggleReveal(a.no, field)}
                                  >
                                    <Icon name={shown ? 'eyeOff' : 'eye'} size={14} />
                                  </button>
                                )}
                                {field !== 'note' && a[field] && copyButton(a, field, label)}
                              </span>
                            </div>
                          );
                        })}
                        <div>
                          <dt>{t('fpAliveCheck')}</dt>
                          <dd className="fp-muted">
                            {a.aliveCheckedAt === null ? t('fpAliveNever') : ago(a.aliveCheckedAt)}
                          </dd>
                          <span className="fp-row" />
                        </div>
                      </dl>
                      <div className="fp-credential-foot">
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() => {
                            void run(poolApi.giveBack(a.no), t('fpReturnedToast', { n: a.no })).then(
                              (ok) => {
                                if (!ok) return;
                                clearReveals(a.no);
                                setReporting(null);
                              },
                            );
                          }}
                        >
                          <Icon name="rotate" size={14} />
                          {t('fpReturn')}
                        </button>
                        <button
                          type="button"
                          className="btn danger"
                          aria-expanded={reporting === a.no}
                          onClick={() => setReporting(reporting === a.no ? null : a.no)}
                        >
                          <Icon name="flag" size={14} />
                          {t('fpReport')}
                        </button>
                      </div>
                      {reporting === a.no && (
                        <div className="fp-report">
                          <p>{t('fpReportHelp')}</p>
                          {(Object.keys(REPORT_REASON_KEYS) as FbReportReason[]).map((reason) => (
                            <button
                              type="button"
                              className="btn sm"
                              key={reason}
                              disabled={busy}
                              onClick={() => {
                                const note = `${t(REPORT_REASON_KEYS[reason])} (${user.name})${a.note ? ` · ${a.note}` : ''}`;
                                void run(
                                  poolApi.report(a.no, reason, note),
                                  t('fpReportedToast', { n: a.no }),
                                ).then((ok) => {
                                  if (!ok) return;
                                  clearReveals(a.no);
                                  setReporting(null);
                                });
                              }}
                            >
                              {t(REPORT_REASON_KEYS[reason])}
                            </button>
                          ))}
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() => setReporting(null)}
                          >
                            {t('fpCancel')}
                          </button>
                        </div>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      )}
      {manager && editor && (
        <AccountEditor
          key={editor === 'new' ? 'new' : editor.no}
          account={editor === 'new' ? null : editor}
          accounts={accounts}
          activity={activity}
          fleet={fleet}
          challenges={challenges}
          onClose={() => setEditor(null)}
          onSave={(draft) => void save(draft)}
          onSendLogin={(workerId) => {
            if (editor === 'new' || busy) return;
            void sendLogin(editor.no, workerId).then((ok) => ok && setEditor(null));
          }}
          onRetire={() => {
            if (editor === 'new' || busy) return;
            void run(poolApi.retire(editor.no)).then((ok) => ok && setEditor(null));
          }}
          onRemove={() => {
            if (editor === 'new' || busy) return;
            void run(poolApi.remove(editor.no)).then((ok) => ok && setEditor(null));
          }}
        />
      )}
      {manager && importing && (
        <AccountImport
          accounts={accounts}
          onClose={() => setImporting(false)}
          onImport={(drafts, batch) => {
            if (busy) return;
            void run(
              poolApi.importRows(batch, drafts),
              t('fpImportedToast', { n: drafts.length }),
            ).then((ok) => {
              if (!ok) return;
              setImporting(false);
              setFilter('all');
              setQuery('');
            });
          }}
        />
      )}
      {addingToFleet !== null && fleetProxies.proxies !== null && (
        <AddToFleetDialog no={addingToFleet} proxies={fleetProxies.proxies} limit={fleetProxies.limit}
          onClose={() => setAddingToFleet(null)} onDone={() => { setAddingToFleet(null); fleetChanged(); }} />
      )}
      {removingFromFleet && (
        <RemoveFromFleetDialog slot={removingFromFleet} onClose={() => setRemovingFromFleet(null)}
          onDone={() => { setRemovingFromFleet(null); fleetChanged(); }} />
      )}
      {unparking && (
        <UnparkDialog slot={unparking} onClose={() => setUnparking(null)}
          onDone={() => { setUnparking(null); onSlotsChanged?.(); }} />
      )}
    </div>
  );
}
