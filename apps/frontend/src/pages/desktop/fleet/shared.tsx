import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FilterChips } from '../../../components/FilterChips';
import { Icon } from '../../../components/Icon';
import { NotConnectedCard } from '../../../components/NotConnectedCard';
import { Modal } from '../../../components/Modal';
import { ApiError } from '../../../lib/api';
import { handleFetchError, showSuccessToast, showWarnToast } from '../../../lib/errorToast';
import { fleetApi, fleetEngineOf, fleetTakesResume, type FleetProfileRecord, type FleetSlot, type FleetWorkerResume } from '../../../lib/fleet';
import { fleetWorkerPath, hrefFor, onLinkClick } from '../../../lib/route';
import { useT } from '../../../lib/i18n';
import { budgetTone, easternClock, easternDateTime, liveness, spanLabel, type Liveness, type Translate } from './fleetBoard';
import type { FleetRow } from './fleetRows';

// ─── Shared by the fleet tabs ─────────────────────────────────────────────────

export const FLEET_POLL_MS = 10_000;
// The coordinator's answers are seconds to build and change slowly; the ERP's
// own tables stay on the 10 s clock.
export const COORDINATOR_POLL_MS = 30_000;

// null while loading; 'unavailable' when the backend has no fleet routes (a
// release that predates them answers 404) or the call failed. The tabs show
// their own empty state for it and never block the rest of the page.
export type Loaded<T> = T | 'unavailable' | null;

export type PollGate = { tick: () => void; reload: () => void };

/**
 * One read at a time. A tick while a read is in flight is dropped: a slow
 * upstream would otherwise stack a request per tick. A reload then is kept
 * and runs once the read lands, since it follows a write the page must show.
 */
export function pollGate(read: () => Promise<unknown>): PollGate {
  let busy = false;
  let again = false;
  const run = (): void => {
    if (busy) return;
    busy = true;
    read().catch(() => undefined).finally(() => {
      busy = false;
      if (again) {
        again = false;
        run();
      }
    });
  };
  return {
    tick: run,
    reload: () => {
      if (busy) again = true;
      else run();
    },
  };
}

// Whether the fleet is a mirror is fixed for the backend's life, so one read
// serves the page load. A failed read counts as not a mirror: the writes
// stay, and the backend still refuses them if it is one.
let mirrorRead: Promise<boolean> | null = null;
let mirrorKnown = false;
let mirrorLive = false;
export function loadFleetMirror(): Promise<boolean> {
  return mirrorRead ??= fleetApi.health().then(h => {
    mirrorLive = h.mirror_live === true;
    return (mirrorKnown = h.mirror === true);
  }).catch(() => false);
}

/** True when this ERP's fleet is prod's read-only copy; every control that writes hides. `on` false skips the read (a purchaser's page). */
export function useFleetMirror(on = true): boolean {
  const [mirror, setMirror] = useState(mirrorKnown);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    void loadFleetMirror().then(m => { if (alive) setMirror(m); });
    return () => { alive = false; };
  }, [on]);
  return on && mirror;
}

export const PROD_FLEET_URL = 'https://inventory.recycleservers.com/#/fleet';

export function FleetMirrorBanner() {
  const { t } = useT();
  return (
    <div className="card" role="status" style={{ marginBottom: 14 }}>
      <div className="card-note">
        <Icon name="lock" size={16} />
        <span>{t(mirrorLive ? 'fleetMirrorLiveNote' : 'fleetMirrorNote')} <a href={PROD_FLEET_URL} target="_blank" rel="noreferrer">{t('fleetMirrorLink')}</a></span>
      </div>
    </div>
  );
}

/**
 * Reads `load` now and every 10 s while the tab is visible, and again the
 * moment it is shown, never while the previous read is still out. `reload`
 * re-reads after an action.
 */
export function useFleetPoll<T>(load: () => Promise<T>, ms: number = FLEET_POLL_MS): { data: Loaded<T>; failed: boolean; reload: () => void } {
  const [data, setData] = useState<Loaded<T>>(null);
  const [failed, setFailed] = useState(false);
  const loadRef = useRef(load);
  loadRef.current = load;
  const alive = useRef(true);
  const gate = useMemo(() => pollGate(() => loadRef.current()
    .then(d => { if (alive.current) { setData(d); setFailed(false); } })
    .catch(() => { if (alive.current) { setFailed(true); setData(prev => (prev === null || prev === 'unavailable' ? 'unavailable' : prev)); } })), []);
  useEffect(() => {
    alive.current = true;
    gate.tick();
    const tick = () => { if (!document.hidden) gate.tick(); };
    const timer = setInterval(tick, ms);
    document.addEventListener('visibilitychange', tick);
    return () => {
      alive.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [gate, ms]);
  return { data, failed, reload: gate.reload };
}

/** A fleet route that is not there yet: an older backend, or one without the tables. */
export const isNotServed = (err: unknown): boolean =>
  err instanceof ApiError && (err.status === 404 || err.status === 501 || err.status === 503);

/** The fleet's routes aren't answering on this ERP: every tab but the pool
 *  is empty until they do. */
export function FleetNotConnected() {
  const { t } = useT();
  return <NotConnectedCard title={t('fleetNotConnectedTitle')} what={t('fleetNotConnectedWhat')} who={t('fleetNotConnectedWho')}
    actions={[{ to: '/fleet/pool', label: t('fleetNotConnectedPool') }]} />;
}

export function UnavailableCard({ text }: { text: string }) {
  return (
    <div className="card">
      <div className="card-body fleet-unavailable">
        <Icon name="info" size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        <span style={{ maxWidth: '65ch' }}>{text}</span>
      </div>
    </div>
  );
}

export function EmptyRow({ cols, children }: { cols: number; children: ReactNode }) {
  return <tr><td colSpan={cols} className="fp-empty">{children}</td></tr>;
}

/** A timestamp as the office reads it, with the full date on hover. */
export function Clock({ at, now }: { at: string | null | undefined; now?: number }) {
  const { locale } = useT();
  if (!at) return <span className="fp-muted">—</span>;
  return <time dateTime={at} title={easternDateTime(at, locale)}>{easternClock(at, locale, now)}</time>;
}

const LIVENESS_CHIP: Record<Liveness, string> = { live: 'chip pos', stale: 'chip warn', dead: 'chip neg', never: 'chip muted' };
const LIVENESS_KEY: Record<Liveness, string> = {
  live: 'fleetSeenLive', stale: 'fleetSeenStale', dead: 'fleetSeenDead', never: 'fleetSeenNever',
};

export function SeenChip({ at, now }: { at: string | null | undefined; now?: number }) {
  const { t, locale } = useT();
  const lv = liveness(at, now);
  return (
    <span className={LIVENESS_CHIP[lv]} title={at ? easternDateTime(at, locale) : undefined}>
      {t(LIVENESS_KEY[lv])}{at && lv !== 'never' ? ` · ${easternClock(at, locale, now)}` : ''}
    </span>
  );
}

/** Minutes of searching against the day's budget: the Fleet tab's ring. With
 *  `unit` "searches" it counts a coordinator worker's searches of its plan. */
export function BudgetRing({ minutes, budget, unit = 'min' }: { minutes: number; budget: number; unit?: 'min' | 'searches' }) {
  const { t } = useT();
  const r = 8;
  const c = 2 * Math.PI * r;
  const frac = budget > 0 ? Math.min(minutes / budget, 1) : 0;
  const tone = budgetTone(minutes, budget);
  const title = unit === 'min' ? t('fleetBudgetOf', { minutes: Math.round(minutes), budget }) : t('fbcSearchesOf', { done: Math.round(minutes), budget });
  return (
    <span className={`ff-searches ff-ring-${tone}`} title={title}>
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
        <circle cx="11" cy="11" r={r} className="ff-ring-track" />
        {frac > 0 && (
          <circle cx="11" cy="11" r={r} className="ff-ring-fill"
            strokeDasharray={`${frac * c} ${c}`} transform="rotate(-90 11 11)" />
        )}
      </svg>
      <span className="mono"><b>{Math.round(minutes)}</b><span className="ff-ring-of">/{budget}{unit === 'min' ? ` ${t('fleetMin')}` : ''}</span></span>
    </span>
  );
}

/** "{span} ago" for a past instant, "in {span}" for a future one, or "—". */
export function agoLabel(t: Translate, at: string | null | undefined, now: number = Date.now()): string {
  if (!at) return '—';
  const diff = Math.round((now - Date.parse(at)) / 60_000);
  if (Number.isNaN(diff)) return '—';
  if (diff < 1 && diff > -1) return t('fleetJustNow');
  return diff > 0 ? t('fleetAgo', { span: spanLabel(t, diff) }) : t('fleetDueIn', { span: spanLabel(t, -diff) });
}

/** The status legend every tab's toolbar starts with: a button per bucket
 *  with its count, the pressed one the filter. `hint` says on hover what a
 *  bucket means. */
export function Legend<K extends string>({ buckets, counts, value, onChange, label, dotClass, hint }: {
  buckets: readonly K[]; counts: Record<K | 'all', number>; value: K | 'all'; onChange: (k: K | 'all') => void;
  label: (k: K | 'all') => string; dotClass: (k: K | 'all') => string; hint?: (k: K | 'all') => string;
}) {
  const all = ['all', ...buckets] as (K | 'all')[];
  return (
    <FilterChips className="fleet-legend" value={value} onChange={onChange}
      chips={all.map(k => ({ key: k, label: label(k), count: counts[k], hint: hint?.(k), className: dotClass(k) }))} />
  );
}

/** A worker's reported state as a chip; an unknown state shows its raw name. */
const WORKER_STATE_CHIP: Record<string, string> = {
  HEALTHY: 'chip pos', DEGRADED: 'chip warn', SESSION_EXPIRED: 'chip neg', CHECKPOINT: 'chip neg',
  CHALLENGE_2FA: 'chip neg', CHALLENGE_EMAIL: 'chip neg', CHALLENGE_CAPTCHA: 'chip neg', DEAD: 'chip neg',
};
export function workerStateLabel(t: Translate, state: string): string {
  const key = `fbcState_${state}`;
  const label = t(key);
  return label === key ? state : label;
}
export function WorkerStateChip({ state }: { state: string }) {
  const { t } = useT();
  return <span className={WORKER_STATE_CHIP[state] ?? 'chip muted'}>{workerStateLabel(t, state)}</span>;
}

// A worker reports within about 20 s of a resume. Still DEAD well after that
// means the try failed, and only a manager's click is left to send another.
const RESUME_SENT_MS = 2 * 60_000;

/** A Mark healthy that waits for the worker's next heartbeat, or that just
 *  went out and the worker has not yet reported anything but DEAD since. */
export function resumeWaiting(resume: FleetWorkerResume | null | undefined, state: string | null, now: number = Date.now()): boolean {
  if (!resume) return false;
  if (resume.delivered_at === null) return true;
  return state === 'DEAD' && now - Date.parse(resume.delivered_at) < RESUME_SENT_MS;
}

/** Marks a worker parked on a page that would not load healthy: it tries the
 *  page again in the browser it has, so no confirm, and no login. A build
 *  before the directive cannot take it, and says so. */
export function MarkHealthyButton({ workerId, version, resume, state, onQueued, className = 'btn sm ghost' }: {
  workerId: string; version: string | null; resume: FleetWorkerResume | null; state: string | null;
  onQueued?: () => void; className?: string;
}) {
  const { t } = useT();
  const mirror = useFleetMirror();
  const [busy, setBusy] = useState(false);
  const waiting = resumeWaiting(resume, state);
  const disabledReason = fleetTakesResume(version) ? null : t('fleetMarkHealthyTooOld');
  const mark = () => {
    setBusy(true);
    fleetApi.resume(workerId)
      .then(() => { showSuccessToast(t('fleetMarkHealthyQueued', { id: workerId })); onQueued?.(); })
      .catch(handleFetchError)
      .finally(() => setBusy(false));
  };
  if (mirror) return null;
  return (
    <button type="button" className={className} disabled={busy || waiting || !!disabledReason}
      title={disabledReason ?? t('fleetMarkHealthyHint')} onClick={e => { e.stopPropagation(); mark(); }}>
      {waiting ? t('fleetMarkHealthySent') : t('fleetMarkHealthy')}
    </button>
  );
}

/** Restarts a worker parked on a moved exit. Unlike Mark healthy this is a new
 *  browser and so a boot login, which is why it asks first and never runs by itself. */
export function RestartWorkerButton({ workerId, resume, state, onQueued, className = 'btn sm ghost' }: {
  workerId: string; resume: FleetWorkerResume | null; state: string | null; onQueued?: () => void; className?: string;
}) {
  const { t } = useT();
  const mirror = useFleetMirror();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const restart = () => {
    setBusy(true);
    fleetApi.resume(workerId)
      .then(() => { showSuccessToast(t('fleetRestartQueued', { id: workerId })); setAsking(false); onQueued?.(); })
      .catch(handleFetchError)
      .finally(() => setBusy(false));
  };
  if (mirror) return null;
  return <>
    <button type="button" className={className} disabled={resumeWaiting(resume, state)} title={t('fleetRestartHint')}
      onClick={e => { e.stopPropagation(); setAsking(true); }}>
      {resumeWaiting(resume, state) ? t('fleetMarkHealthySent') : t('fleetRestart')}
    </button>
    {asking && (
      <Modal onClose={() => { if (!busy) setAsking(false); }} shellStyle={{ maxWidth: 460 }}>
        <ConfirmDialogBody title={t('fleetRestartTitle', { id: workerId })} body={<p>{t('fleetRestartBody')}</p>}
          confirm={t('fleetRestart')} busy={busy} onClose={() => setAsking(false)} onConfirm={restart} />
      </Modal>
    )}
  </>;
}

/** A worker id as a link to its page. */
export function WorkerLink({ id }: { id: string | null | undefined }) {
  if (!id) return <span className="fp-muted">—</span>;
  const path = fleetWorkerPath(id);
  return <a className="mono fleet-link" href={hrefFor(path)} onClick={onLinkClick(path)}>{id}</a>;
}

/** The chrome every tab shares: a card with a title, an optional sub line and
 *  actions on the right. */
export function TabCard({ title, sub, actions, children, className = '' }: {
  title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={`card fleet-card ${className}`.trim()} aria-label={title}>
      <div className="card-head">
        <div>
          <h2 className="card-title">{title}</h2>
          {sub !== undefined && <span className="card-sub">{sub}</span>}
        </div>
        {actions && <div className="fleet-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** Confirm one destructive action; the body says what it does. */
export function ConfirmDialogBody({ title, body, confirm, busy, onClose, onConfirm, danger = false }: {
  title: string; body: ReactNode; confirm: string; busy: boolean; onClose: () => void; onConfirm: () => void; danger?: boolean;
}) {
  const { t } = useT();
  return (
    <>
      <div className="modal-head"><div><div className="modal-title">{title}</div></div></div>
      <div className="modal-body">{body}</div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('cancel')}</button>
        <button type="button" className={`btn primary${danger ? ' fleet-danger' : ''}`} onClick={onConfirm} disabled={busy}>{confirm}</button>
      </div>
    </>
  );
}

// One confirm for a write on a slot: busy while it runs, a toast when done.
function SlotActionDialog({ title, confirm: confirmLabel, body, warn, danger, run, done, onClose, onDone }: {
  title: string; confirm: string; body: string; warn: string; danger?: boolean;
  run: () => Promise<unknown>; done: string; onClose: () => void; onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await run();
      showSuccessToast(done);
      onDone();
    } catch (e) {
      handleFetchError(e);
      setBusy(false);
    }
  };
  const close = () => { if (!busy) onClose(); };
  return (
    <Modal onClose={close} shellStyle={{ maxWidth: 460 }}>
      <ConfirmDialogBody title={title} confirm={confirmLabel} busy={busy} danger={danger} onClose={close} onConfirm={confirm}
        body={<>
          <p>{body}</p>
          <p className="fp-warn">{warn}</p>
        </>} />
    </Modal>
  );
}

// Parking frees the account: its worker's next call is refused and the
// container exits, so a manager must mean it.
export function ParkDialog({ slot, onClose, onDone }: { slot: FleetSlot; onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const no = slot.account_no;
  return <SlotActionDialog title={t('fleetParkTitle', { no })} confirm={t('fleetPark')} danger
    body={t('fleetParkBody', { worker: slot.worker_id ?? '—' })} warn={t('fleetParkWarn')}
    run={() => fleetApi.parkSlot(no)} done={t('fleetParked', { no })} onClose={onClose} onDone={onDone} />;
}

// Unparking makes the account claimable again: the next worker that asks for
// a slot may take it, and that worker's start is a Facebook login.
export function UnparkDialog({ slot, onClose, onDone }: { slot: FleetSlot; onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const no = slot.account_no;
  return <SlotActionDialog title={t('fleetUnparkTitle', { no })} confirm={t('fleetUnpark')}
    body={t('fleetUnparkBody')} warn={t('fleetUnparkWarn')}
    run={() => fleetApi.unparkSlot(no)} done={t('fleetUnparked', { no })} onClose={onClose} onDone={onDone} />;
}

// For a lost account: retiring it drops the slot, and the worker's next
// container claims another free account, which is a Facebook login. A worker
// parked for an operator exits 78 instead and its host leaves it stopped.
export function RetireSlotDialog({ accountNo: no, workerId, operator, onClose, onDone }: {
  accountNo: number; workerId: string | null; operator: boolean; onClose: () => void; onDone: () => void;
}) {
  const { t } = useT();
  return <SlotActionDialog title={t('fleetRetireTitle', { no })} confirm={t('fleetRetireFree')} danger
    body={t('fleetRetireBody', { worker: workerId ?? '—' })} warn={operator ? t('fleetRetireOperator') : t('fleetRetireWarn')}
    run={() => fleetApi.retireSlot(no)} done={t('fleetRetiredFreed', { no })} onClose={onClose} onDone={onDone} />;
}

// Retires the accounts one at a time through the per-row endpoint, so each
// keeps its own lost-account guard: one a Re-login revived since the page's
// poll is refused, and the rest still go.
export function ReleaseParkedDialog({ rows, skipped, onClose, onDone }: {
  rows: readonly FleetRow[]; skipped: number; onClose: () => void; onDone: () => void;
}) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    let released = 0;
    let failed: unknown = null;
    const refused: number[] = [];
    for (const r of rows) {
      const no = r.slot!.account_no;
      try {
        await fleetApi.retireSlot(no);
        released += 1;
      } catch (e) {
        failed ??= e;
        refused.push(no);
      }
    }
    if (released > 0) showSuccessToast(t('fleetReleasedN', { n: released }));
    if (refused.length > 0) {
      showWarnToast(t('fleetReleaseRefused', { list: refused.map(no => `#${no}`).join(', ') }));
      if (released === 0) handleFetchError(failed);
    }
    onDone();
  };
  const close = () => { if (!busy) onClose(); };
  return (
    <Modal onClose={close} shellStyle={{ maxWidth: 520 }}>
      <ConfirmDialogBody title={t('fleetReleaseParkedTitle', { n: rows.length })} confirm={t('fleetReleaseParkedConfirm', { n: rows.length })}
        busy={busy} danger onClose={close} onConfirm={confirm}
        body={<>
          <p>{t('fleetReleaseParkedBody')}</p>
          <ul className="fleet-release-list">
            {rows.map(r => (
              <li key={r.key}>
                <span>{t('fleetAccountNo', { no: r.slot!.account_no })}</span>
                <span className="mono">{r.workerId}</span>
                {r.state ? <WorkerStateChip state={r.state} /> : <span className="chip neg">{t('fleetKindParked')}</span>}
              </li>
            ))}
          </ul>
          {skipped > 0 && <p className="fp-muted">{t('fleetReleaseParkedSkipped', { n: skipped })}</p>}
          <p className="fp-warn">{t('fleetReleaseParkedWarn')}</p>
        </>} />
    </Modal>
  );
}

// Lifting a quarantine early lets the next worker that asks claim the account.
export function ReleaseQuarantineButton({ slot, onDone }: { slot: FleetSlot; onDone: () => void }) {
  const { t } = useT();
  const mirror = useFleetMirror();
  const [busy, setBusy] = useState(false);
  const release = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await fleetApi.releaseQuarantine(slot.account_no);
      showSuccessToast(t('fleetQuarantineReleased', { no: slot.account_no }));
      onDone();
    } catch (e) {
      handleFetchError(e);
    } finally {
      setBusy(false);
    }
  };
  if (mirror) return null;
  return (
    <button type="button" className="btn sm" onClick={release} disabled={busy} title={t('fleetQuarantineReleaseHint')}>
      {t('fleetQuarantineRelease')}
    </button>
  );
}

/** A slot's engine, with the CloakBrowser fingerprint it carries. */
export function EngineChip({ slot }: { slot: Pick<FleetSlot, 'device' | 'profile'> }) {
  const { t } = useT();
  const d = slot.device;
  if (fleetEngineOf(d) === 'stock') return <span className="fp-muted">{t('fleetEngine_stock')}</span>;
  return (
    <>
      <span><span className="chip info">{t('fleetEngine_cloak')}</span></span>
      {d?.cloak_seed !== undefined && <small className="mono">{t('fleetCloakSeed', { seed: d.cloak_seed, gpu: d.cloak_gpu ?? '—' })}</small>}
      {slot.profile && <ProfileLaunch profile={slot.profile} />}
    </>
  );
}

/** What an account's browser showed the first time, which later launches are held to. */
function ProfileLaunch({ profile: p }: { profile: FleetProfileRecord }) {
  const { t, locale } = useT();
  const when = p.first_launched_at ? easternDateTime(p.first_launched_at, locale) : null;
  const line = !when ? t('fleetProfileNotLaunched')
    : p.fingerprint ? t('fleetProfileLinked', { when, build: p.build ?? '—' })
    : t('fleetProfileNotMeasured', { when });
  return <small title={p.fingerprint ? t('fleetProfileFingerprint', { fingerprint: p.fingerprint.slice(0, 12) }) : undefined}>{line}</small>;
}

/** For a planned change such as a new build: the fingerprint moved and only a manager can say that's expected. */
export function AcceptProfileButton({ no, build, onDone, className = 'btn sm ghost' }: {
  no: number; build: string | null; onDone?: () => void; className?: string;
}) {
  const { t } = useT();
  const mirror = useFleetMirror();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const accept = () => {
    setBusy(true);
    fleetApi.acceptSlotProfile(no)
      .then(() => { showSuccessToast(t('fleetProfileAccepted', { no })); setAsking(false); onDone?.(); })
      .catch(handleFetchError)
      .finally(() => setBusy(false));
  };
  if (mirror) return null;
  return <>
    <button type="button" className={className} title={t('fleetParkHint_profile_changed')} onClick={e => { e.stopPropagation(); setAsking(true); }}>
      {t('fleetProfileAccept')}
    </button>
    {asking && (
      <Modal onClose={() => { if (!busy) setAsking(false); }} shellStyle={{ maxWidth: 460 }}>
        <ConfirmDialogBody title={t('fleetProfileAcceptTitle', { no })} body={<p>{t('fleetProfileAcceptBody', { build: build ?? '—' })}</p>}
          confirm={t('fleetProfileAccept')} busy={busy} onClose={() => setAsking(false)} onConfirm={accept} />
      </Modal>
    )}
  </>;
}
