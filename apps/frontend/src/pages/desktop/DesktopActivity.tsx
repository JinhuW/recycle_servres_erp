import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ACTIVITY_ACTIONS, ACTIVITY_AREAS, type ActivityAction, type ActivityArea,
} from '@recycle-erp/shared';
import type { AccessKey } from '@recycle-erp/shared';
import { Icon, type IconName } from '../../components/Icon';
import { ViewOnlyNote } from '../../components/ViewOnlyNote';
import { useHeld } from '../../lib/access';
import { mayFollow } from '../../lib/desktopNav';
import { ListSkeleton } from '../../components/Skeleton';
import { api } from '../../lib/api';
import { handleFetchError } from '../../lib/errorToast';
import { useMemberNames, type MemberOption } from '../../lib/useManagers';
import { fmtDate, fmtUSD } from '../../lib/format';
import { useT } from '../../lib/i18n';
import {
  createdEventParts, fieldLabel, linePhotoEventDetail, managerChangedLine, ownerChangedLine, poStageName, poStatusLabel, productsCount,
  renderValue, sellStatusLabel, type Translate,
} from '../../lib/orderPresentation';
import { activityRecordHref, onLinkClick, readHashQuery, replaceHashQuery } from '../../lib/route';
import { FIELD_KEY, eventAgent } from '../../components/AccountingBits';
import { fmtCny, type AcctEvent } from '../../lib/accounting';
import { fieldValue } from './accounting/reviewBits';
import { boxCheckEventLines } from '../../lib/boxCheck';
import { aiReviewEventText } from '../../lib/aiReview';
import { useSentinel } from '../../lib/useSentinel';

// The global audit register — every change made across all five ledgers, in
// one record. Read-only; the source tables are append-only by trigger.
//
// Deliberately not the dot-and-rail timeline used by OrderActivityLog and
// DesktopActivityDrawer: at full width those can't be scanned by actor and the
// diff ends up buried in a card body. Here the five lanes stay aligned so a
// column of price movements can be read straight down.

type Actor = { id: string; name: string | null; initials: string | null };
type Event = {
  id: string;
  area: ActivityArea;
  createdAt: string;
  kind: string;
  action: ActivityAction;
  target: string;
  targetRef: string | null;
  detail: Record<string, unknown>;
  actor: Actor | null;
};
// `counts` only rides the first page — the backend skips the (cursor-blind,
// unfiltered-by-cursor) count query on scroll pages, so loadMore keeps the
// numbers it already has rather than blanking the pills.
type Feed = { events: Event[]; counts?: Record<string, number>; nextCursor: string | null };

const AREAS: { id: 'all' | ActivityArea; tKey: string }[] = [
  { id: 'all',   tKey: 'acAreaAll' },
  { id: 'po',    tKey: 'acAreaPo' },
  { id: 'so',    tKey: 'acAreaSo' },
  { id: 'inv',   tKey: 'acAreaInv' },
  { id: 'price', tKey: 'acAreaPrice' },
  { id: 'acct',  tKey: 'acAreaAcct' },
];
const AREA_TKEY = Object.fromEntries(AREAS.map(a => [a.id, a.tKey])) as Record<'all' | ActivityArea, string>;
// Every area this page can draw, sent with each read: the server leaves out
// any area a later release adds, which this bundle would have no words for.
const AREAS_PARAM = ACTIVITY_AREAS.join(',');

const ACTION_TKEY: Record<ActivityAction, string> = {
  created: 'acActCreated', status: 'acActStatus', edited: 'acActEdited',
  added: 'acActAdded', removed: 'acActRemoved', priced: 'acActPriced',
  moved: 'acActMoved', archived: 'acActArchived', note: 'acActNote',
  reviewed: 'acActReviewed', queried: 'acActQueried',
};

// Chip tone per action, reusing the .chip classes from tokens.css.
const ACTION_TONE: Record<ActivityAction, string> = {
  created: 'pos', status: 'info', edited: '', added: 'pos', removed: 'neg',
  priced: 'warn', moved: 'info', archived: '', note: '',
  reviewed: 'pos', queried: 'info',
};

const RANGES: { days: number; tKey: string }[] = [
  { days: 0, tKey: 'acRangeAll' },
  { days: 1, tKey: 'acRangeToday' },
  { days: 3, tKey: 'acRange3' },
  { days: 7, tKey: 'acRange7' },
];

/** A ledger's raw kind as words: `manager_changed` is "Manager changed". */
export function kindLabel(kind: string, t: Translate): string {
  const key = 'acKind_' + kind;
  const s = t(key);
  if (s !== key) return s;
  // A kind a later release adds still reads as words until it has its own.
  const words = kind.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A changed field's name in the reader's language. */
export function fieldName(field: string, t: Translate): string {
  const key = 'acField_' + field;
  const s = t(key);
  return s !== key ? s : fieldLabel(field);
}

// Stage moves carry the lifecycle slug (`ready_to_pay`); a status its English
// label, read as the record's own chip reads it; everything else its value as
// the field reads it.
export function valueText(field: string, v: unknown, ctx: { t: Translate; locale: string; area?: ActivityArea }): string {
  if (typeof v === 'string' && (field === '' || field === 'lifecycle') && /^[a-z]+(_[a-z]+)*$/.test(v)) {
    const stage = poStageName(v, ctx.t);
    if (stage !== v) return stage;
  }
  if (typeof v === 'string' && field === 'status') {
    return ctx.area === 'so' ? sellStatusLabel(v, ctx.t) : poStatusLabel(v, ctx.t);
  }
  return renderValue(field, v, ctx.locale);
}

/** Where a price came from, in words. The person is the row's own. */
export function priceSourceText(source: unknown, t: Translate): string | null {
  if (typeof source !== 'string' || !source) return null;
  const [kind, ...rest] = source.split(':');
  const ref = rest.join(':');
  switch (kind) {
    case 'manual': return t('acPriceSrcManual');
    case 'import': return t('acPriceSrcImport');
    case 'mcp': return t('acPriceSrcApp');
    case 'sale': return ref ? t('acPriceSrcSaleOf', { id: ref }) : t('acPriceSrcSale');
    case 'bid': return ref ? t('acPriceSrcBidOf', { id: ref }) : t('acPriceSrcBid');
    default: return source;
  }
}

type Change = { field: string; from: unknown; to: unknown };
type Summary = { diff?: Change; shown?: { k: string; from: string; to: string }; note?: string; plain?: string };
type Ctx = { locale: string; t: Translate; members: MemberOption[] };

// The Accounting book's events read in its own words: its field names, yuan,
// and the entry each one is about. The detail is the entry history's own.
type AcctDetail = AcctEvent['detail'] & {
  entry: { direction: string; kind: string; amountCny: number; record: string | null };
};

function acctDiffs(d: AcctDetail, ctx: Ctx) {
  return Object.entries(d.changes ?? {}).map(([k, ch]) => ({
    k: FIELD_KEY[k] ? ctx.t(FIELD_KEY[k]) : k,
    from: fieldValue(k, ch.from, { t: ctx.t, locale: ctx.locale, people: ctx.members }),
    to: fieldValue(k, ch.to, { t: ctx.t, locale: ctx.locale, people: ctx.members }),
  }));
}

function summariseAcct(e: Event, ctx: Ctx): Summary {
  const { t, locale } = ctx;
  const d = e.detail as AcctDetail;
  switch (e.kind) {
    case 'created': return {
      plain: [t('acctDir_' + d.entry.direction), t('acctKind_' + d.entry.kind) + (d.entry.record ? ' ' + d.entry.record : ''),
        fmtCny(d.entry.amountCny, locale)].join(' · '),
    };
    case 'edited': {
      const diffs = acctDiffs(d, ctx);
      return {
        shown: diffs[0],
        note: [diffs.length > 1 ? t('acAndMore', { n: diffs.length - 1 }) : null,
          d.clearedReview ? t('acAcctReviewCleared') : null].filter(Boolean).join(' · ') || undefined,
      };
    }
    case 'voided': return { plain: t('acAcctVoided', { reason: d.reason ?? '' }) };
    case 'restored': return { plain: t('acAcctRestored') };
    case 'unlinked': return { plain: t('acAcctUnlinked', { id: d.orderId ?? '' }) };
    case 'reviewed': return {
      plain: t('acAcctReviewed'), note: t('acAcctSignedOff', { amount: fmtCny(d.amountCny ?? d.entry.amountCny, locale) }),
    };
    case 'unreviewed': return { plain: t('acAcctUnreviewed') };
    case 'queried': return { plain: t('acAcctAsked', { text: d.text ?? '' }) };
    case 'answered': return { plain: t('acAcctAnswered', { text: d.text ?? '' }) };
    case 'query_withdrawn': return { plain: t('acAcctQueryWithdrawn') };
    case 'attachment_added': return { plain: t('acAcctAttachAdded', { name: d.filename ?? '' }) };
    case 'attachment_removed': return { plain: t('acAcctAttachRemoved', { name: d.filename ?? '' }) };
    default: return { plain: '' };
  }
}

// Reduce an event to the one line the Change lane shows. Returns either a
// field diff (rendered as struck-old → solid-new) or a plain sentence.
function summarise(e: Event, ctx: Ctx): Summary {
  const { locale, t } = ctx;
  if (e.area === 'acct') return summariseAcct(e, ctx);
  const d = e.detail;
  const changes = Array.isArray(d.changes) ? (d.changes as Change[]) : null;
  if (changes?.length) {
    return {
      diff: changes[0],
      note: changes.length > 1
        ? t('acAndMore', { n: changes.length - 1 })
        : (d.partNumber as string) || undefined,
    };
  }
  if (e.area === 'price') {
    return {
      diff: { field: 'price', from: null, to: d.price },
      note: [priceSourceText(d.source, t), d.note].filter(Boolean).join(' · ') || undefined,
    };
  }
  // status_meta_changed carries a note or an attachment, not a from/to pair —
  // rendering it as a diff prints "attachment_added → —".
  if (e.kind === 'status_meta_changed') {
    if (d.field === 'note') return { plain: String(d.to ?? ''), note: String(d.status ?? '') };
    return {
      plain: t(d.field === 'attachment_removed' ? 'acFileRemoved' : 'acFileAdded'),
      note: String(d.filename ?? ''),
    };
  }
  // Same shape as an attachment — a filename with no from/to pair, which the
  // generic branches below would render as a bare filename either way round.
  if (e.kind === 'box_check_flagged') {
    const { count, lines } = boxCheckEventLines(d, t);
    return { plain: t('acBoxCheckFlagged', { n: String(count) }), note: lines.join(' · ') || undefined };
  }
  if (e.kind === 'ai_review_done') return { plain: aiReviewEventText(d, t) };
  if (e.area === 'po' && e.kind === 'manager_changed') return { plain: managerChangedLine(d, t) };
  if (e.area === 'po' && e.kind === 'owner_changed') return { plain: ownerChangedLine(d) };
  // Found stock, as the PO, the sell order and the lot each log it.
  if (e.kind === 'line_found' || e.kind === 'stock_found' || (e.area === 'inv' && e.kind === 'found')) {
    return {
      plain: [d.partNumber, t('acFoundUnits', { n: Number(d.qty ?? 0) })].filter(Boolean).join(' · '),
      note: typeof d.note === 'string' ? d.note : undefined,
    };
  }
  if (e.kind === 'lines_moved') {
    return {
      plain: t(d.direction === 'in' ? 'historyMovedIn' : 'historyMovedOut', {
        n: Number(d.units ?? 0), id: String(d.otherOrderId ?? ''),
      }),
    };
  }
  if (e.kind === 'line_photo_added' || e.kind === 'line_photo_removed') {
    return {
      plain: t(e.kind === 'line_photo_added' ? 'acPhotoAdded' : 'acPhotoRemoved'),
      note: linePhotoEventDetail(d) || undefined,
    };
  }
  if (d.field !== undefined && (d.from !== undefined || d.to !== undefined)) {
    return { diff: { field: String(d.field), from: d.from, to: d.to } };
  }
  if (d.from !== undefined && d.to !== undefined) {
    return { diff: { field: '', from: d.from, to: d.to } };
  }
  // Shared with OrderActivityLog so the same event doesn't read two ways.
  if (e.kind === 'created') {
    return { plain: createdEventParts(d, t).join(' · ') };
  }
  if (e.kind === 'submitted') {
    return { plain: [
      productsCount(t, (d.lineCount as number) ?? 0),
      t('acNUnits', { n: (d.qty as number) ?? 0 }),
      fmtUSD((d.totalCost as number) ?? 0, locale),
    ].join(' · ') };
  }
  if (d.partNumber) {
    return { plain: [d.partNumber, d.qty ? t('acQty', { n: d.qty as number }) : null]
      .filter(Boolean).join(' · ') };
  }
  if (d.filename) return { plain: String(d.filename) };
  return { plain: '' };
}

const AREA_ICON: Record<ActivityArea, IconName> = {
  po: 'file', so: 'tag', inv: 'inventory', price: 'trending', acct: 'cash', ebay: 'tag',
};

// The tab whose records an area's history is: the API refuses an area by name
// to someone without it.
const AREA_KEY: Record<ActivityArea, AccessKey> = {
  po: 'orders.view', so: 'sellorders.view', inv: 'inventory.view',
  price: 'market.view', acct: 'rmb.view', ebay: 'ebay.view',
};

// The Accounting page's Log button lands here filtered to its book.
const areaFromUrl = (held: readonly AccessKey[]): 'all' | ActivityArea => {
  const a = readHashQuery().get('area');
  return a && (ACTIVITY_AREAS as readonly string[]).includes(a) && held.includes(AREA_KEY[a as ActivityArea])
    ? (a as ActivityArea) : 'all';
};

/**
 * The record an event opens, for whoever can open it. Without settings.manage
 * the server keeps the PO area to the viewer's own POs, which open for them.
 */
export function activityLinkFor(held: readonly AccessKey[], area: ActivityArea, targetRef: string | null): string | null {
  const href = activityRecordHref(area, targetRef);
  return href && mayFollow(held, href.slice(1), area === 'po') ? href : null;
}

export function DesktopActivity() {
  const { t, locale } = useT();
  const held = useHeld();

  const [area, setArea] = useState<'all' | ActivityArea>(() => areaFromUrl(held));
  // The area travels in the address, so a copied link opens the same view.
  useEffect(() => {
    const q = readHashQuery();
    if (area === 'all') q.delete('area'); else q.set('area', area);
    replaceHashQuery(q);
  }, [area]);
  const [action, setAction] = useState<'' | ActivityAction>('');
  const [actor, setActor] = useState('');
  const [days, setDays] = useState(0);
  const [search, setSearch] = useState('');

  const [feed, setFeed] = useState<Feed | null>(null);
  // Members who have left too: they are in the history, as actors and payers.
  const members = useMemberNames();
  const [loadingMore, setLoadingMore] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  // Guards against a slow first request landing after a faster later one and
  // overwriting it with stale rows.
  const reqId = useRef(0);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const params = useCallback((cursor?: string) => {
    const p = new URLSearchParams({ areas: AREAS_PARAM });
    if (area !== 'all') p.set('area', area);
    if (action) p.set('action', action);
    if (actor) p.set('actor', actor);
    if (search.trim()) p.set('q', search.trim());
    if (days) {
      const from = new Date();
      from.setDate(from.getDate() - (days - 1));
      from.setHours(0, 0, 0, 0);
      p.set('since', from.toISOString());
    }
    if (cursor) p.set('cursor', cursor);
    return p;
  }, [area, action, actor, search, days]);

  useEffect(() => {
    const id = ++reqId.current;
    const handle = setTimeout(() => {
      setFeed(null);
      setOpen(new Set());
      api.get<Feed>(`/api/activity?${params()}`)
        .then(r => { if (id === reqId.current) setFeed(r); })
        .catch(handleFetchError);
    }, 200);
    return () => clearTimeout(handle);
  }, [params]);

  const loadMore = useCallback(() => {
    if (!feed?.nextCursor || loadingMore) return;
    const id = reqId.current;
    setLoadingMore(true);
    api.get<Feed>(`/api/activity?${params(feed.nextCursor)}`)
      // A filter change mid-flight bumps reqId and resets the feed; dropping
      // the response here stops an older page appending under new filters.
      .then(r => { if (id === reqId.current) setFeed(prev => prev && ({
        ...r,
        events: [...prev.events, ...r.events],
        // Spreading `r` would clobber the pills with undefined — scroll pages
        // deliberately carry no counts.
        counts: r.counts ?? prev.counts,
      })); })
      .catch(handleFetchError)
      .finally(() => setLoadingMore(false));
  }, [feed?.nextCursor, loadingMore, params]);

  // Auto-load the next page as the end of the list scrolls into view.
  // rootMargin starts the fetch a screenful early so the rows are usually
  // already there by the time you reach the bottom.
  useSentinel(sentinelRef, loadMore, !!feed?.nextCursor, { rootMargin: '400px 0px' });

  const reset = () => {
    setArea('all'); setAction(''); setActor(''); setDays(0); setSearch('');
  };

  // Group by local day so the register gets its page-break rules.
  const groups = useMemo(() => {
    const out: { key: string; date: Date; events: Event[] }[] = [];
    for (const e of feed?.events ?? []) {
      const d = new Date(e.createdAt);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      const last = out[out.length - 1];
      if (last?.key === key) last.events.push(e);
      else out.push({ key, date: d, events: [e] });
    }
    return out;
  }, [feed]);

  const toggle = (id: string) => setOpen(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('acTitle')}</h1>
          <div className="page-sub">{t('acSub')}</div>
          <ViewOnlyNote access="activity.view" />
        </div>
        <span className="chip info">
          <Icon name="lock" size={10} /> {t('acImmutable')}
        </span>
      </div>

      <div className="ac-deck">
        <div className="ac-areas" role="group" aria-label={t('acFilterByArea')}>
          {AREAS.filter(a => a.id === 'all' || held.includes(AREA_KEY[a.id])).map(a => (
            <button
              key={a.id}
              type="button"
              className="ac-area"
              data-area={a.id}
              aria-pressed={area === a.id}
              onClick={() => setArea(a.id)}
            >
              <span className="ac-bar" />
              {t(a.tKey)}
              <span className="ac-n">{feed?.counts?.[a.id] ?? '—'}</span>
            </button>
          ))}
        </div>

        <div className="ac-controls">
          <div className="ac-search">
            <Icon name="search" size={13} />
            <input
              className="input"
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={t('acSearchPlaceholder')}
              aria-label={t('acSearchPlaceholder')}
            />
          </div>
          <select
            className="select" value={actor} aria-label={t('acFilterByPerson')}
            onChange={e => setActor(e.target.value)}
          >
            <option value="">{t('acAnyone')}</option>
            {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <select
            className="select" value={action} aria-label={t('acFilterByAction')}
            onChange={e => setAction(e.target.value as '' | ActivityAction)}
          >
            <option value="">{t('acAnyAction')}</option>
            {ACTIVITY_ACTIONS.map(a => (
              <option key={a} value={a}>{t(ACTION_TKEY[a])}</option>
            ))}
          </select>
          <select
            className="select" value={days} aria-label={t('acFilterByRange')}
            onChange={e => setDays(Number(e.target.value))}
          >
            {RANGES.map(r => <option key={r.days} value={r.days}>{t(r.tKey)}</option>)}
          </select>
          <button type="button" className="ac-reset" onClick={reset}>{t('acClear')}</button>
        </div>
      </div>

      <div className="ac-register">
        <div className="ac-scroll">
          <div className="ac-inner">
            <div className="ac-lanes" aria-hidden="true">
              <span />
              <span>{t('acLaneTime')}</span>
              <span>{t('acLanePerson')}</span>
              <span>{t('acLaneRecord')}</span>
              <span>{t('acLaneAction')}</span>
              <span>{t('acLaneChange')}</span>
            </div>

            {feed === null && <ListSkeleton rows={8} />}

            {feed !== null && groups.length === 0 && (
              <div className="ac-empty">
                <div className="ac-big">{t('acEmptyTitle')}</div>
                {t('acEmptyHint')}
              </div>
            )}

            {groups.map(g => (
              <div key={g.key}>
                <div className="ac-day">
                  {fmtDate(g.date, locale)}
                  <span className="ac-line" />
                  <span className="ac-n">
                    {g.events.length} {g.events.length === 1 ? t('acEvent') : t('acEvents')}
                  </span>
                </div>
                {g.events.map(e => {
                  const s = summarise(e, { locale, t, members });
                  // An Accounting event nobody made says what did it, as its history does.
                  const who = (e.area === 'acct' ? eventAgent(e as Pick<AcctEvent, 'kind' | 'detail'>, t) : null)
                    ?? e.actor?.name ?? t('acUnattributed');
                  const isOpen = open.has(e.id);
                  const recordHref = activityLinkFor(held, e.area, e.targetRef);
                  const time = new Date(e.createdAt)
                    .toLocaleTimeString(locale, { hour12: false });
                  return (
                    <div key={e.id}>
                      <button
                        type="button"
                        className="ac-row"
                        data-area={e.area}
                        aria-expanded={isOpen}
                        onClick={() => toggle(e.id)}
                      >
                        <span className="ac-stripe" />
                        <span className="ac-t">{time}</span>
                        <span className="ac-who">
                          <span className="avatar sm" style={{ width: 20, height: 20, fontSize: 9 }}>
                            {e.actor?.initials ?? '—'}
                          </span>
                          <span>{who}</span>
                        </span>
                        <span className={'ac-target' + (e.area === 'inv' || e.area === 'price' ? ' ac-dim' : '')}>
                          {e.target}
                        </span>
                        <span className={'chip ' + ACTION_TONE[e.action]} style={{ width: 'fit-content' }}>
                          {t(ACTION_TKEY[e.action])}
                        </span>
                        <span className="ac-change">
                          {s.shown ? (
                            <>
                              <span className="ac-k">{s.shown.k} </span>
                              <span className="ac-was">{s.shown.from}</span>
                              <span className="ac-arr">→</span>
                              <span className="ac-now">{s.shown.to}</span>
                              {s.note && <span className="ac-more">{s.note}</span>}
                            </>
                          ) : s.diff ? (
                            <>
                              <span className="ac-k">
                                {s.diff.field ? fieldName(s.diff.field, t) : kindLabel(e.kind, t)}{' '}
                              </span>
                              {s.diff.from !== null && s.diff.from !== undefined && (
                                <span className="ac-was">{valueText(s.diff.field, s.diff.from, { t, locale, area: e.area })}</span>
                              )}
                              <span className="ac-arr">→</span>
                              <span className="ac-now">{valueText(s.diff.field, s.diff.to, { t, locale, area: e.area })}</span>
                              {s.note && <span className="ac-more">{s.note}</span>}
                            </>
                          ) : (
                            <>
                              <span className="ac-plain">{s.plain}</span>
                              {s.note && <span className="ac-more">{s.note}</span>}
                            </>
                          )}
                        </span>
                      </button>

                      {isOpen && (
                        <div className="ac-detail">
                          <div className="ac-detail-inner">
                            <div className="ac-detail-grid">
                              <Field k={t('acLaneRecord')} v={e.target} />
                              <Field k={t('acFieldArea')} v={t(AREA_TKEY[e.area])} />
                              <Field k={t('acFieldKind')} v={kindLabel(e.kind, t)} />
                              <Field k={t('acLanePerson')} v={who} />
                              <Field
                                k={t('acFieldWhen')}
                                v={new Date(e.createdAt).toLocaleString(locale, {
                                  dateStyle: 'medium', timeStyle: 'medium',
                                })}
                              />
                            </div>
                            {e.area === 'acct' && !!e.detail.changes && (
                              <div className="ac-diffs">
                                {acctDiffs(e.detail as AcctDetail, { locale, t, members }).map((c, i) => (
                                  <div key={i}>
                                    <span className="ac-k">{c.k}: </span>
                                    <span className="ac-was">{c.from}</span>
                                    <span className="ac-arr">→</span>
                                    <span className="ac-now">{c.to}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                            {Array.isArray(e.detail.changes) && (
                              <div className="ac-diffs">
                                {(e.detail.changes as Change[]).map((c, i) => (
                                  <div key={i}>
                                    <span className="ac-k">{fieldName(c.field, t)}: </span>
                                    <span className="ac-was">{valueText(c.field, c.from, { t, locale, area: e.area })}</span>
                                    <span className="ac-arr">→</span>
                                    <span className="ac-now">{valueText(c.field, c.to, { t, locale, area: e.area })}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                            {recordHref && (
                              <div>
                                <a className="btn sm" href={recordHref} onClick={onLinkClick(recordHref.slice(1))}>
                                  <Icon name={AREA_ICON[e.area]} size={12} />
                                  {t('acOpenRecord')}
                                </a>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}

            {feed?.nextCursor && (
              <div className="ac-more-row" aria-live="polite">
                {loadingMore && <span className="busy-spinner" />}
                <span>{loadingMore ? t('acLoading') : t('acScrollForMore')}</span>
              </div>
            )}
            {/* Sits after the last row so the observer fires as the tail of
                the list comes into view, not when the page first renders. */}
            <div ref={sentinelRef} className="ac-sentinel" aria-hidden="true" />
          </div>
        </div>

        <div className="ac-foot">
          <Icon name="shield" size={11} />
          <span>
            {feed
              ? `${feed.events.length} / ${feed.counts?.all ?? feed.events.length} ${t('acEvents')}`
              : t('acLoading')}
          </span>
          <span style={{ marginLeft: 'auto' }}>{t('acAppendOnly')}</span>
        </div>
      </div>

      <div className="ac-note">
        <b>{t('acLegendTitle')}</b> {t('acLegendBody')}
        <div className="ac-legend">
          {AREAS.filter(a => a.id !== 'all').map(a => (
            <span key={a.id}>
              <i style={{ background: {
                po: 'var(--info)', so: 'var(--accent)',
                inv: 'oklch(0.72 0.13 75)', price: 'oklch(0.55 0.16 295)', acct: 'oklch(0.4 0.03 250)',
                ebay: 'var(--warn)',
              }[a.id as ActivityArea] }} />
              {t(a.tKey)}
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

function Field({ k, v }: { k: string; v: string }) {
  return (
    <div className="ac-field">
      <span className="ac-field-k">{k}</span>
      <span className="ac-field-v">{v}</span>
    </div>
  );
}
