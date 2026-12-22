import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon, type IconName } from '../../components/Icon';
import { useT } from '../../lib/i18n';
import { categoryName } from '../../lib/orderPresentation';
import { useSentinel } from '../../lib/useSentinel';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { handleFetchError } from '../../lib/errorToast';
import { fmtCalendarDayShort, fmtUSD, fmtUSD0, relTime } from '../../lib/format';
import { priceSources, categoryFilterOptions } from '../../lib/lookups';
import type { RefPrice } from '../../lib/types';
import { TableSkeleton } from '../../components/Skeleton';
import { staleness, STALE_DAYS } from '../../lib/marketStaleness';
import { TARGET_MARGIN_FALLBACK } from '../../lib/useMarketLookup';
import { usePreference } from '../../lib/preferences';
import { MarketPriceImportDialog } from './MarketPriceImportDialog';
import { maxBuyAt, paidTone, parseManualPrice, priceHint } from '../../lib/marketPrice';

// ─── Sparkline ───────────────────────────────────────────────────────────────
function Sparkline({
  values, color = 'var(--accent)', width = 100, height = 28,
}: { values: number[]; color?: string; width?: number; height?: number }) {
  if (!values || values.length < 2) return null;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const range = max - min || 1;
  const pad = 3;
  const x = (i: number) => pad + (i / (values.length - 1)) * (width - pad * 2);
  const y = (v: number) => height - pad - ((v - min) / range) * (height - pad * 2);
  const path = values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y(v)}`).join(' ');
  const area = path + ` L ${x(values.length - 1)} ${height - pad} L ${x(0)} ${height - pad} Z`;
  const lastIdx = values.length - 1;
  return (
    <svg width={width} height={height} style={{ display: 'block', flexShrink: 0 }}>
      <path d={area} fill={color} fillOpacity="0.12" />
      <path d={path} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(lastIdx)} cy={y(values[lastIdx])} r={2.4} fill="white" stroke={color} strokeWidth="1.5" />
    </svg>
  );
}

function TrendBadge({ value }: { value: number }) {
  const { t } = useT();
  if (Math.abs(value) < 0.005) {
    return (
      <span style={{ fontSize: 11.5, color: 'var(--fg-subtle)', display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap' }}>
        <Icon name="minus" size={11} /> {t('invFlatView')}
      </span>
    );
  }
  const up = value > 0;
  const color = up ? 'var(--pos)' : 'var(--neg)';
  return (
    <span style={{ fontSize: 11.5, color, display: 'inline-flex', alignItems: 'center', gap: 3, fontWeight: 500, whiteSpace: 'nowrap' }}>
      <Icon name={up ? 'arrowUp' : 'arrowDown'} size={11} />
      {(up ? '+' : '−')}{Math.abs(value * 100).toFixed(1)}%
    </span>
  );
}

function DemandPill({ level }: { level: 'high' | 'medium' | 'low' }) {
  const { t } = useT();
  const map: Record<string, { label: string; cls: string; icon: IconName }> = {
    high:   { label: t('mktDemandHigh'),   cls: 'pos',  icon: 'zap' },
    medium: { label: t('mktDemandSteady'), cls: 'info', icon: 'minus' },
    low:    { label: t('mktDemandSlow'),   cls: 'warn', icon: 'clock' },
  };
  const m = map[level] || map.medium;
  return <span className={'chip ' + m.cls} style={{ fontSize: 10.5 }}><Icon name={m.icon} size={10} /> {m.label}</span>;
}

// The eBay sale of the last 30 days with the lowest price per unit, linked; or
// why there is none.
function EbaySoldCell({ sold }: { sold: RefPrice['ebaySold'] }) {
  const { t, locale } = useT();
  if (sold.price == null || !sold.url || !sold.soldOn) {
    const why = sold.skip === 'empty' ? t('mktEbaySkipEmpty')
      : sold.skip === 'note' ? t('mktEbaySkipNote')
      : sold.skip === 'no_match' ? t('mktEbayNoSale')
      : t('mktEbayNotChecked');
    return (
      <>
        <div className="mono muted">—</div>
        <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)' }}>{why}</div>
      </>
    );
  }
  const when = fmtCalendarDayShort(sold.soldOn, locale);
  return (
    <>
      <a
        className="mono"
        href={sold.url}
        target="_blank"
        rel="noreferrer noopener"
        title={sold.title ?? undefined}
        onClick={(ev) => ev.stopPropagation()}
        style={{ fontWeight: 500, color: 'var(--accent-strong)' }}
      >{fmtUSD(sold.price, locale)}</a>
      <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)' }}>
        {sold.qty != null && sold.qty > 1
          ? t('mktEbaySoldLot', { when, n: sold.qty, total: fmtUSD(sold.total, locale) })
          : t('mktEbaySoldOn', { when })}
      </div>
    </>
  );
}

// ─── Main ────────────────────────────────────────────────────────────────────

type Sort =
  | 'recent' | 'sell-high' | 'rising' | 'falling' | 'samples'
  | 'oldest' | 'label-asc' | 'label-desc' | 'part-asc' | 'part-desc'
  | 'lastsell-high' | 'lastsell-low' | 'maxbuy-high' | 'maxbuy-low'
  | 'paid-high' | 'paid-low' | 'ebaysold-high' | 'ebaysold-low';

// The curated dropdown options; a header click can set any other Sort, and the
// select then shows a synthetic "sorted by column" entry instead of going blank.
const DROPDOWN_SORTS: Sort[] = ['recent', 'sell-high', 'rising', 'falling', 'samples'];

// Clickable column headers → server sort values. `first` is the direction a
// fresh click starts with: text reads ascending, numbers highest-first,
// Updated newest-first; clicking again flips it.
const COL_SORTS = {
  item:    { asc: 'label-asc',    desc: 'label-desc',    first: 'asc' },
  part:    { asc: 'part-asc',     desc: 'part-desc',     first: 'asc' },
  sell:    { asc: 'lastsell-low', desc: 'lastsell-high', first: 'desc' },
  trend:   { asc: 'falling',      desc: 'rising',        first: 'desc' },
  maxbuy:  { asc: 'maxbuy-low',   desc: 'maxbuy-high',   first: 'desc' },
  paid:    { asc: 'paid-low',     desc: 'paid-high',     first: 'desc' },
  ebay:    { asc: 'ebaysold-low', desc: 'ebaysold-high', first: 'desc' },
  updated: { asc: 'oldest',       desc: 'recent',        first: 'desc' },
} as const satisfies Record<string, { asc: Sort; desc: Sort; first: 'asc' | 'desc' }>;
type ColKey = keyof typeof COL_SORTS;

export function DesktopMarket() {
  const { t, locale } = useT();
  const { user } = useAuth();
  const isManager = user?.role === 'manager';
  const [filter, setFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [items, setItems] = useState<RefPrice[]>([]);
  const [targetMargin, setTargetMargin] = useState(TARGET_MARGIN_FALLBACK);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [editing, setEditing] = useState<null | { row: RefPrice & { maxBuy: number | null } }>(null);
  const [showStaleOnly, setShowStaleOnly] = usePreference('market.showStaleOnly', false);
  const [needsPrice, setNeedsPrice] = useState(false);
  const [howToHidden, setHowToHidden] = usePreference('market.howToHidden', false);
  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [importing, setImporting] = useState(false);
  // Bumped after a price import so the first page refetches with the new prices.
  const [reloadKey, setReloadKey] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLTableRowElement>(null);
  // Bumped on every first-page (re)load; lets an in-flight loadMore drop its
  // result when the query shape changed underneath it.
  const genRef = useRef(0);

  const colDir = (col: ColKey): 'asc' | 'desc' | null =>
    sort === COL_SORTS[col].asc ? 'asc' : sort === COL_SORTS[col].desc ? 'desc' : null;
  const clickHeader = (col: ColKey) => {
    const c = COL_SORTS[col];
    const dir = colDir(col);
    setSort(dir === null ? c[c.first] : dir === 'asc' ? c.desc : c.asc);
  };
  const sortableTh = (col: ColKey, label: string, className?: string, style?: React.CSSProperties) => {
    const dir = colDir(col);
    return (
      <th
        className={className}
        style={{ ...style, cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}
        aria-sort={dir === null ? undefined : dir === 'asc' ? 'ascending' : 'descending'}
        title={t('mktSortByColumn')}
        onClick={() => clickHeader(col)}
      >
        {label}
        {dir && <span aria-hidden style={{ marginLeft: 4, fontSize: 9 }}>{dir === 'asc' ? '▲' : '▼'}</span>}
      </th>
    );
  };

  // Category, search, sort and the stale filter are all applied server-side so
  // pagination stays consistent; the desktop list pages 100 rows at a time.
  const buildParams = useCallback((offset: number) => {
    const params = new URLSearchParams();
    if (filter !== 'all') params.set('category', filter);
    if (search.trim()) params.set('q', search.trim());
    params.set('sort', sort);
    if (showStaleOnly) params.set('staleOnly', '1');
    if (needsPrice) params.set('needsPrice', '1');
    if (offset > 0) params.set('offset', String(offset));
    return params;
  }, [filter, search, sort, showStaleOnly, needsPrice]);

  // First page — refetched (debounced) whenever the query shape changes.
  useEffect(() => {
    const handle = setTimeout(() => {
      const gen = ++genRef.current;
      api.get<{ items: RefPrice[]; total: number; targetMargin?: number }>(`/api/market?${buildParams(0)}`)
        .then(r => {
          if (gen !== genRef.current) return;
          setItems(r.items);
          setTotal(r.total);
          if (typeof r.targetMargin === 'number') setTargetMargin(r.targetMargin);
        })
        .catch(handleFetchError)
        .finally(() => setLoadedOnce(true));
    }, 200);
    return () => clearTimeout(handle);
  }, [buildParams, reloadKey]);

  const hasMore = items.length < total;

  // Append the next page. Offset = how many rows we already hold.
  const loadMore = useCallback(() => {
    if (loadingMore || items.length >= total) return;
    const gen = genRef.current;
    setLoadingMore(true);
    api.get<{ items: RefPrice[]; total: number }>(`/api/market?${buildParams(items.length)}`)
      .then(r => {
        if (gen !== genRef.current) return;
        setItems(prev => prev.concat(r.items));
        setTotal(r.total);
      })
      .catch(handleFetchError)
      .finally(() => setLoadingMore(false));
  }, [loadingMore, items.length, total, buildParams]);

  const rows = useMemo(
    () => items.map(p => {
      // Prefer the recorded last_price over avg_sell as the basis. Both can be
      // null on brand-new rows; if so, leave maxBuy null and the cell renders an
      // em-dash.
      const basis = p.lastPrice ?? p.avgSell;
      const maxBuy = p.maxBuy != null
        ? p.maxBuy
        : basis != null ? +(basis * (1 - targetMargin)).toFixed(2) : null;
      return { ...p, maxBuy };
    }),
    [items, targetMargin],
  );

  // Fetch the next page when the sentinel row scrolls into the table viewport.
  // Re-armed on every loadMore identity change; the sentinel unmounts at the end.
  useSentinel(sentinelRef, loadMore, true, { root: scrollRef, rootMargin: '300px' });

  return (
    <>
      <style>{`
        .pencil-btn { opacity: 0.55; }
        .row-hover:hover .pencil-btn { opacity: 1; }
        .pencil-btn:hover { background: var(--bg-soft) !important; color: var(--accent-strong) !important; }
        /* Fixed layout pins column widths to the colgroup so content-visibility
           rows can't reflow the table horizontally as they enter/leave paint. */
        .mkt-table { table-layout: fixed; }
        .table-scroll .mkt-table { min-width: 1150px; }
        /* Browser-native windowing: skip layout/paint for off-screen rows.
           Keeps the DOM cost flat no matter how many pages accumulate; degrades
           to rendering everything where unsupported. */
        .mkt-table tbody tr.mkt-vrow { content-visibility: auto; contain-intrinsic-size: auto 56px; }
        /* Fixed columns can't widen to fit, so wrap long tokens (part numbers)
           instead of letting them overflow into the neighbouring cell. */
        .mkt-table td { overflow-wrap: anywhere; }
      `}</style>
      <div className="page-head">
        {/* Shrinkable, so the long subtitle wraps instead of pushing the
            import button onto a line of its own. */}
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <h1 className="page-title">{t('marketValue')}</h1>
          <div className="page-sub">
            {t('mktSubPre')}<strong style={{ color: 'var(--accent-strong)' }}>{t('mktSubEmphasis')}</strong>{t('mktSubPost')}
          </div>
        </div>
        {isManager && (
          <div className="page-actions">
            <button className="btn" onClick={() => setImporting(true)}>
              <Icon name="upload" size={14} /> {t('mktImportButton')}
            </button>
          </div>
        )}
      </div>

      {/* How-to banner */}
      {!howToHidden && (
      <div style={{
        display: 'flex', gap: 14, padding: '14px 16px',
        background: 'linear-gradient(135deg, var(--accent-soft), var(--bg-elev))',
        border: '1px solid color-mix(in oklch, var(--accent) 22%, var(--border))',
        borderRadius: 12,
      }}>
        <div style={{
          width: 36, height: 36, borderRadius: 10,
          background: 'white', color: 'var(--accent-strong)',
          display: 'grid', placeItems: 'center', flexShrink: 0,
          border: '1px solid color-mix(in oklch, var(--accent) 30%, transparent)',
        }}>
          <Icon name="zap" size={18} />
        </div>
        <div style={{ flex: 1, fontSize: 13, lineHeight: 1.55 }}>
          <strong>{t('mktHowToTitle')}</strong>
          <div style={{ color: 'var(--fg-muted)', marginTop: 2 }}>
            {t('mktHowToBody')}
          </div>
        </div>
        <button
          type="button"
          className="btn sm ghost"
          aria-label={t('mktHowToDismiss')}
          title={t('mktHowToDismiss')}
          onClick={() => setHowToHidden(true)}
          style={{ alignSelf: 'flex-start', flexShrink: 0 }}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      )}

      <div className="card">
        <div className="card-head" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div className="seg">
              {categoryFilterOptions().map(f => (
                <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
                  {f === 'all' ? t('all') : categoryName(f, t)}
                </button>
              ))}
            </div>
            <select
              className="select"
              style={{ width: 'auto', minWidth: 240, height: 32, fontSize: 12.5, padding: '0 28px 0 12px' }}
              value={sort}
              onChange={e => setSort(e.target.value as Sort)}
            >
              <option value="recent">{t('mktSortRecent')}</option>
              <option value="sell-high">{t('mktSortSellHigh')}</option>
              <option value="rising">{t('mktSortRising')}</option>
              <option value="falling">{t('mktSortFalling')}</option>
              <option value="samples">{t('mktSortSamples')}</option>
              {/* A header-click sort isn't one of the curated options; without
                  this the select would render as empty. */}
              {!DROPDOWN_SORTS.includes(sort) && (
                <option value={sort} hidden>{t('mktSortByColumn')}</option>
              )}
            </select>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--fg-muted)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showStaleOnly}
                onChange={(e) => setShowStaleOnly(e.target.checked)}
              />
              {t('marketShowStaleOnly')}
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--fg-muted)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={needsPrice}
                onChange={(e) => setNeedsPrice(e.target.checked)}
              />
              {t('mktNeedsPrice')}
            </label>
            {howToHidden && (
              <button type="button" className="btn sm ghost" onClick={() => setHowToHidden(false)}>
                <Icon name="info" size={12} /> {t('mktHowToShow')}
              </button>
            )}
          </div>
          <div style={{ position: 'relative' }}>
            <Icon name="search" size={13} style={{
              position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)',
              color: 'var(--fg-subtle)',
            }} />
            <input
              className="input"
              placeholder={t('searchPart')}
              style={{ paddingLeft: 30, height: 32, fontSize: 12.5, width: 260 }}
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
        </div>

        <div className="table-scroll" ref={scrollRef}>
          {!loadedOnce ? (
            <TableSkeleton rows={10} cols={8} />
          ) : (
          <table className="table mkt-table">
            <colgroup>
              {/* Sums to the scroller's width at 1440, so every header reads whole there. */}
              <col style={{ width: 245 }} />
              <col style={{ width: 115 }} />
              <col style={{ width: 130 }} />
              <col style={{ width: 160 }} />
              <col style={{ width: 145 }} />
              <col style={{ width: 125 }} />
              <col style={{ width: 100 }} />
              <col style={{ width: 95 }} />
              <col style={{ width: 35 }} />
            </colgroup>
            <thead>
              <tr>
                {sortableTh('item', t('mktColItemSpec'))}
                {sortableTh('part', t('partNumber'))}
                {sortableTh('sell', t('mktColLastSell'), 'num', { color: 'var(--pos)' })}
                {sortableTh('trend', t('mktCol12wTrend'))}
                {sortableTh('maxbuy', t('mktColMaxBuy'), 'num', { color: 'var(--accent-strong)' })}
                {sortableTh('ebay', t('mktColEbaySold'), 'num')}
                {sortableTh('paid', t('lastPaid'), 'num')}
                {sortableTh('updated', t('mktColUpdated'))}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const isOpen = openKey === r.id;
                const sellHistory = r.recentPrices.map(p => p.price);
                const stale = staleness(r.lastPriceAt);
                const trendColor = r.trend > 0.005 ? 'var(--pos)' : r.trend < -0.005 ? 'var(--neg)' : 'var(--fg-muted)';
                // Null target = auto-tracked, never bought yet → no badge.
                const tone = paidTone(r.target, r.maxBuy, targetMargin);
                const toneColor = tone === 'on' ? 'var(--pos)' : tone === 'over' ? 'var(--warn)' : 'var(--neg)';
                return (
                  <Fragment key={r.id}>
                    <tr
                      className="row-hover mkt-vrow"
                      style={{ cursor: 'pointer' }}
                      onClick={() => setOpenKey(isOpen ? null : r.id)}
                    >
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div style={{
                            width: 32, height: 32, borderRadius: 8, flexShrink: 0,
                            background: r.category === 'RAM' ? 'var(--info-soft)'
                                      : r.category === 'SSD' ? 'var(--pos-soft)'
                                      : r.category === 'HDD' ? 'oklch(0.96 0.04 295)'
                                      : 'var(--warn-soft)',
                            color: r.category === 'RAM' ? 'oklch(0.45 0.13 250)'
                                 : r.category === 'SSD' ? 'var(--accent-strong)'
                                 : r.category === 'HDD' ? 'oklch(0.45 0.16 295)'
                                 : 'oklch(0.45 0.13 75)',
                            display: 'grid', placeItems: 'center',
                          }}>
                            <Icon name={r.category === 'RAM' ? 'chip' : (r.category === 'SSD' || r.category === 'HDD') ? 'drive' : 'box'} size={15} />
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 500 }}>{r.label}</div>
                            <div style={{ fontSize: 11, color: 'var(--fg-subtle)', display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span>{r.sub}</span>
                              <DemandPill level={r.demand} />
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="mono muted" style={{ fontSize: 11 }}>{r.partNumber}</td>
                      <td className="num" style={{ position: 'relative' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
                          <div>
                            {r.lastPrice == null ? (
                              <div className="mono muted">—</div>
                            ) : (
                              <div
                                style={{
                                  display: 'inline-flex', alignItems: 'center', gap: 6,
                                  padding: stale.isStale ? '2px 8px' : 0,
                                  borderRadius: 6,
                                  background: stale.isStale
                                    ? 'color-mix(in oklch, var(--neg) 8%, transparent)'
                                    : 'transparent',
                                }}
                                title={stale.isStale ? t('mktStaleTooltip', { d: STALE_DAYS }) : undefined}
                              >
                                {stale.isStale && (
                                  <Icon name="alert" size={11} style={{ color: 'var(--neg)' }} />
                                )}
                                <span
                                  className="mono"
                                  style={{
                                    fontWeight: 600, fontSize: 14,
                                    color: stale.isStale ? 'var(--neg)' : 'var(--pos)',
                                  }}
                                >{fmtUSD(r.lastPrice, locale)}</span>
                              </div>
                            )}
                            <div style={{ fontSize: 10.5, color: stale.isStale ? 'var(--neg)' : 'var(--fg-subtle)' }}>
                              {r.lastPriceAt
                                ? `${relTime(r.lastPriceAt, locale)}${stale.isStale ? ` · ${t('mktStaleSuffix')}` : ''}`
                                : t('mktNoDataStale')}
                            </div>
                          </div>
                          {isManager && (
                            <button
                              type="button"
                              className="pencil-btn"
                              aria-label={t('marketUpdatePrice')}
                              title={t('marketUpdatePrice')}
                              onClick={(e) => { e.stopPropagation(); setEditing({ row: r }); }}
                              style={{
                                transition: 'opacity 120ms, background 120ms, color 120ms',
                                background: 'transparent', border: 'none', cursor: 'pointer',
                                color: 'var(--fg-subtle)', padding: 4, borderRadius: 4,
                              }}
                            >
                              <Icon name="edit" size={13} />
                            </button>
                          )}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <Sparkline values={sellHistory} color={trendColor} width={72} />
                          <TrendBadge value={r.trend} />
                        </div>
                      </td>
                      <td className="num">
                        {r.maxBuy == null ? (
                          <span className="mono muted">—</span>
                        ) : (
                          <div style={{
                            display: 'inline-flex', alignItems: 'baseline', gap: 4,
                            padding: '4px 8px', borderRadius: 6,
                            background: 'color-mix(in oklch, var(--accent) 8%, transparent)',
                            border: '1px dashed color-mix(in oklch, var(--accent) 35%, transparent)',
                          }}>
                            <span style={{ fontSize: 10, color: 'var(--accent-strong)', fontWeight: 600 }}>≤</span>
                            <span className="mono" style={{ fontWeight: 600, color: 'var(--accent-strong)' }}>{fmtUSD(r.maxBuy, locale)}</span>
                          </div>
                        )}
                      </td>
                      <td className="num"><EbaySoldCell sold={r.ebaySold} /></td>
                      <td className="num">
                        <div className="mono" style={{ color: tone === 'none' ? 'var(--fg-subtle)' : tone === 'material' ? 'var(--neg)' : 'var(--fg)', fontWeight: 500 }}>
                          {fmtUSD(r.target, locale)}
                        </div>
                        {tone !== 'none' && (
                          <div style={{ fontSize: 10.5, color: toneColor }}>
                            {tone === 'on' ? `✓ ${t('mktOnTarget')}` : tone === 'over' ? t('mktSlightlyOver') : t('mktOverCeiling')}
                          </div>
                        )}
                      </td>
                      <td className="muted" style={{ fontSize: 11.5 }}>{relTime(r.updatedAt, locale)}</td>
                      <td>
                        <Icon
                          name={isOpen ? 'chevronDown' : 'chevronRight'}
                          size={14}
                          style={{ color: 'var(--fg-subtle)' }}
                        />
                      </td>
                    </tr>
                    {isOpen && (
                      <tr style={{ background: 'var(--bg-soft)' }}>
                        <td colSpan={9} style={{ padding: 18 }}>
                          <DetailExpand row={r} sellHistory={sellHistory} targetMargin={targetMargin} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {hasMore && (
                <tr ref={sentinelRef}>
                  <td colSpan={9} style={{ padding: 16, textAlign: 'center', color: 'var(--fg-subtle)', fontSize: 12 }}>
                    {t('mktLoadingMore')}
                  </td>
                </tr>
              )}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={9} style={{ padding: 32, textAlign: 'center', color: 'var(--fg-subtle)' }}>
                    {t('mktNoMatching')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          )}
        </div>

        <div style={{
          padding: '12px 18px', borderTop: '1px solid var(--border)',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          fontSize: 12, color: 'var(--fg-subtle)',
        }}>
          <div>{t('mktShowingOf', { n: rows.length, total })}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Icon name="info" size={11} />
            {t('mktMaxBuyExplain', { pct: (targetMargin * 100).toFixed(0), d: STALE_DAYS })}
          </div>
        </div>

        {editing && (
          <ManualPriceDialog
            row={editing.row}
            targetMargin={targetMargin}
            onClose={() => setEditing(null)}
            onSaved={(price, atIso) => {
              setItems(prev => prev.map(it => it.id === editing.row.id
                // The max buy and the last-paid tone read off the new price now,
                // not after the next load.
                ? { ...it, lastPrice: price, lastPriceAt: atIso, maxBuy: maxBuyAt(price, targetMargin),
                    recentPrices: [...(it.recentPrices ?? []), { ts: atIso, price }].slice(-12) }
                : it));
              setEditing(null);
            }}
          />
        )}
      </div>

      {importing && (
        <MarketPriceImportDialog
          onClose={() => setImporting(false)}
          onApplied={() => {
            setImporting(false);
            setReloadKey(k => k + 1);
          }}
        />
      )}
    </>
  );
}

// ─── Expanded row ────────────────────────────────────────────────────────────
function DetailExpand({
  row, sellHistory, targetMargin,
}: { row: RefPrice; sellHistory: number[]; targetMargin: number }) {
  const { t, locale } = useT();
  // No cost series: the chart used to draw one as 70% of each sell price and
  // label it Cost, beside real sales. Until a cost feed exists the chart says
  // so instead of inventing one.
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: 18 }}>
      <div className="card" style={{ padding: 16, background: 'var(--bg-elev)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 12, color: 'var(--fg-subtle)', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600 }}>
              {t('mktSellVsCost')}
            </div>
            <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 4 }}>
              {t('mktSellVsCostSub')}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 12, fontSize: 11 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span style={{ width: 10, height: 2, background: 'var(--pos)', display: 'inline-block' }} /> {t('mktLegendSell')}
            </span>
            <span style={{ color: 'var(--fg-subtle)' }}>{t('mktNoCostData')}</span>
          </div>
        </div>
        <DualLineChart sell={sellHistory} cost={[]} />
      </div>

      <div className="card" style={{ padding: 16, background: 'var(--bg-elev)' }}>
        <div style={{ fontSize: 12, color: 'var(--fg-subtle)', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600, marginBottom: 12 }}>
          {t('mktBuyingGuide')}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <GuideRow label={t('mktAvgSellPrice')}    value={fmtUSD(row.avgSell, locale)} tone="pos" emphasis />
          <GuideRow label={t('mktRecMaxBuy')}       value={fmtUSD(row.maxBuy, locale)}  tone="accent" emphasis sub={t('mktMarginFloor', { pct: (targetMargin * 100).toFixed(0) })} />
          <GuideRow label={t('mktLastPaidTeam')}    value={fmtUSD(row.target, locale)}  sub={row.target == null || row.maxBuy == null ? t('mktNoBuysYet') : row.target <= row.maxBuy ? t('mktWithinTarget') : t('mktAboveCeiling')} />
          <GuideRow label={t('rangeSeen')}          value={`${fmtUSD0(row.low, locale)} — ${fmtUSD0(row.high, locale)}`} sub={t('mktBrokerQuotes')} />
          <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />
          <GuideRow
            label={t('mktCurrentStock')}
            value={t('units', { n: row.stock })}
            sub={row.stock > 30 ? t('mktStockHigh') : row.stock < 8 ? t('mktStockLow') : t('mktStockNormal')}
          />
        </div>
      </div>

      <div className="card" style={{ padding: 16, background: 'var(--bg-elev)' }}>
        <div style={{ fontSize: 12, color: 'var(--fg-subtle)', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600, marginBottom: 12 }}>
          {t('mktPriceSources')}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {priceSources.map((s) => {
            // 'internal-sales' is the team's own number — pulled from PO
            // sell_price projections in the last 30d. Every other source has
            // no feed yet and says so: it used to show the average sell price
            // nudged by a few percent, dressed as a broker quote.
            const isInternal = s.id === 'internal-sales';
            const v = isInternal ? row.internalSales.avgPrice : null;
            const sub = isInternal
              ? (row.internalSales.samples > 0 ? t('mktSourceSamples', { n: row.internalSales.samples }) : null)
              : t('mktNoFeed');
            return (
              <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                <span style={{ color: 'var(--fg-muted)' }}>{s.label}</span>
                <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 6 }}>
                  {sub && <span style={{ fontSize: 10.5, color: 'var(--fg-subtle)' }}>{sub}</span>}
                  <span className="mono" style={{ fontWeight: 500 }}>{fmtUSD(v, locale)}</span>
                </span>
              </div>
            );
          })}
        </div>
        {(() => {
          const stale = staleness(row.lastPriceAt);
          const label = stale.isStale
            ? t('mktConfStale')
            : row.samples > 20 ? t('mktConfHigh') : row.samples > 10 ? t('mktConfMedium') : t('mktConfLow');
          const color = stale.isStale
            ? 'var(--neg)'
            : row.samples > 20 ? 'var(--pos)' : row.samples > 10 ? 'var(--warn)' : 'var(--neg)';
          return (
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)', fontSize: 11, color: 'var(--fg-subtle)' }}>
              {t('mktConfidenceLabel')} <strong style={{ color }}>{label}</strong>{' '}
              {t('mktConfBasedOn', { n: row.samples, sources: priceSources.filter((s) => s.id === 'internal-sales').length })}
            </div>
          );
        })()}
      </div>
    </div>
  );
}

function GuideRow({
  label, value, tone, emphasis, sub,
}: { label: string; value: string; tone?: 'pos' | 'accent'; emphasis?: boolean; sub?: string }) {
  const color = tone === 'pos' ? 'var(--pos)' : tone === 'accent' ? 'var(--accent-strong)' : 'var(--fg)';
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
        <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{label}</span>
        <span className="mono" style={{ fontSize: emphasis ? 16 : 13, fontWeight: emphasis ? 600 : 500, color }}>{value}</span>
      </div>
      {sub && <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

function DualLineChart({ sell, cost }: { sell: number[]; cost: number[] }) {
  const w = 460, h = 160, padL = 36, padR = 8, padT = 10, padB = 22;
  const all = [...sell, ...cost];
  const max = Math.max(...all);
  const min = Math.min(...all) * 0.85;
  const range = max - min || 1;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const x = (i: number) => padL + (i / (sell.length - 1)) * innerW;
  const y = (v: number) => padT + innerH - ((v - min) / range) * innerH;
  const path = (arr: number[]) => arr.map((v, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y(v)}`).join(' ');
  const ticks = [min, min + range / 2, max];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 160 }}>
      {ticks.map((tv, i) => (
        <g key={i}>
          <line x1={padL} x2={w - padR} y1={y(tv)} y2={y(tv)} stroke="var(--border)" strokeDasharray="2 4" />
          <text x={padL - 6} y={y(tv) + 3} fontSize={9} textAnchor="end" fill="var(--fg-subtle)">
            {'$' + Math.round(tv)}
          </text>
        </g>
      ))}
      {cost.length > 0 && (
        <path d={path(cost)} fill="none" stroke="var(--fg-muted)" strokeWidth={1.5} strokeDasharray="3 3" />
      )}
      <path d={`${path(sell)} L ${x(sell.length - 1)} ${y(min)} L ${x(0)} ${y(min)} Z`} fill="var(--pos)" fillOpacity="0.08" />
      <path d={path(sell)} fill="none" stroke="var(--pos)" strokeWidth={2} />
      <circle cx={x(sell.length - 1)} cy={y(sell[sell.length - 1])} r={3.5} fill="white" stroke="var(--pos)" strokeWidth={2} />
      {cost.length > 0 && (
        <circle cx={x(cost.length - 1)} cy={y(cost[cost.length - 1])} r={3}   fill="white" stroke="var(--fg-muted)" strokeWidth={1.5} />
      )}
      {[0, Math.floor(sell.length / 2), sell.length - 1].map(i => (
        <text key={i} x={x(i)} y={h - 6} fontSize={9} textAnchor="middle" fill="var(--fg-subtle)">W{i + 1}</text>
      ))}
    </svg>
  );
}

function ManualPriceDialog({
  row, targetMargin, onClose, onSaved,
}: {
  row: RefPrice & { maxBuy: number | null };
  targetMargin: number;
  onClose: () => void;
  onSaved: (price: number, atIso: string) => void;
}) {
  const { t, locale } = useT();
  const hint = priceHint(row);
  const [price, setPrice] = useState<string>(hint == null ? '' : String(hint.price));
  const [note, setNote] = useState<string>('');
  const [saving, setSaving] = useState(false);

  const parsed = parseManualPrice(price);
  async function save() {
    const n = parsed;
    if (n == null || saving) return;
    setSaving(true);
    try {
      const r = await api.post<{ lastPrice: number; lastPriceAt: string }>(
        `/api/market/${row.id}/manual-price`,
        { price: n, note: note.trim() || undefined },
      );
      onSaved(r.lastPrice, r.lastPriceAt);
    } catch (err) {
      handleFetchError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') save();
      }}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.32)',
        display: 'grid', placeItems: 'center', zIndex: 50,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 320, background: 'var(--bg)', border: '1px solid var(--border)',
          borderRadius: 12, padding: 18, boxShadow: '0 12px 40px rgba(0,0,0,0.18)',
        }}
      >
        <div style={{ fontSize: 13, fontWeight: 600 }}>{row.label}</div>
        <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginBottom: 14 }}>{row.partNumber ?? '—'}</div>
        <label style={{ fontSize: 11, color: 'var(--fg-muted)', display: 'block', marginBottom: 4 }}>USD</label>
        <input
          className="input"
          type="number"
          inputMode="decimal"
          step="0.01"
          min="0"
          autoFocus
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          style={{ width: '100%', fontSize: 16, marginBottom: 6 }}
        />
        <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginBottom: 4 }}>
          {hint == null ? t('mktPriceHintNone')
            : hint.source === 'last' ? t('mktPriceHintLast')
            : hint.source === 'avg' ? t('mktPriceHintAvg')
            : hint.source === 'internal' ? t('mktPriceHintInternal')
            : t('mktPriceHintEbay')}
        </div>
        <div style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'baseline',
          fontSize: 12, marginBottom: 12, padding: '6px 8px', borderRadius: 6,
          background: 'color-mix(in oklch, var(--accent) 8%, transparent)',
        }}>
          <span style={{ color: 'var(--fg-muted)' }}>{t('mktLiveMaxBuy', { pct: (targetMargin * 100).toFixed(0) })}</span>
          <span className="mono" style={{ fontWeight: 600, color: 'var(--accent-strong)' }}>
            {parsed == null ? '—' : fmtUSD(maxBuyAt(parsed, targetMargin), locale)}
          </span>
        </div>
        <input
          className="input"
          type="text"
          maxLength={280}
          placeholder={t('marketPriceNotePlaceholder')}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          style={{ width: '100%', fontSize: 12, marginBottom: 14 }}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>{t('cancel')}</button>
          <button
            type="button"
            className="btn primary"
            onClick={save}
            disabled={saving || parsed == null}
          >{saving ? '…' : t('save')}</button>
        </div>
      </div>
    </div>
  );
}
