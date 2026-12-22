import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { PhHeader } from '../components/PhHeader';
import { useT } from '../lib/i18n';
import { categoryName } from '../lib/orderPresentation';
import { api } from '../lib/api';
import { handleFetchError } from '../lib/errorToast';
import { fmtUSD, fmtUSD0, relTime } from '../lib/format';
import { categoryFilterOptions } from '../lib/lookups';
import { usePhScrolled } from '../lib/usePhScrolled';
import type { RefPrice } from '../lib/types';
import { PhoneListSkeleton } from '../components/Skeleton';

export function Market() {
  const { t, locale } = useT();
  const [filter, setFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<RefPrice[]>([]);
  // The full filtered count. The API pages at 100 and the screen used to stop
  // at the first page, quietly cut to 30, with a header claiming that was all.
  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const queryOf = (offset: number) => {
    const params = new URLSearchParams();
    if (filter !== 'all') params.set('category', filter);
    if (search.trim()) params.set('q', search.trim());
    if (offset) params.set('offset', String(offset));
    return `/api/market?${params}`;
  };
  // Which list a page belongs to. A filter or search change starts a new one,
  // and so does its first page landing, so a Load more still in flight for
  // the old list (or sent before page 1 replaced it) is dropped, not appended.
  const listGen = useRef(0);
  const loadMore = async () => {
    const gen = listGen.current;
    setLoadingMore(true);
    try {
      const r = await api.get<{ items: RefPrice[]; total: number }>(queryOf(items.length));
      if (gen !== listGen.current) return;
      setItems(prev => [...prev, ...r.items]);
      setTotal(r.total);
    } catch (e) { handleFetchError(e); }
    finally { setLoadingMore(false); }
  };
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolled = usePhScrolled(scrollRef);

  useEffect(() => {
    let alive = true;
    listGen.current++;
    const handle = setTimeout(() => {
      api.get<{ items: RefPrice[]; total?: number }>(queryOf(0))
        .then(r => {
          if (!alive) return;
          listGen.current++;
          setItems(r.items);
          setTotal(r.total ?? r.items.length);
        })
        .catch(handleFetchError)
        .finally(() => { if (alive) setLoadedOnce(true); });
    }, 250);
    return () => { alive = false; clearTimeout(handle); };
  }, [filter, search]);

  return (
    <>
      <PhHeader title={t('marketTitle')} sub={t('marketSub', { n: total })} scrolled={scrolled} />
      <div className="ph-scroll" ref={scrollRef}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px', background: 'var(--accent-soft)', border: '1px solid color-mix(in oklch, var(--accent) 25%, transparent)', borderRadius: 12, marginTop: 4, fontSize: 12, color: 'var(--accent-strong)' }}>
          <Icon name="zap" size={14} style={{ marginTop: 1, flexShrink: 0 }} />
          <div>{t('marketHint')}</div>
        </div>

        <div style={{ position: 'relative', marginTop: 12 }}>
          <Icon name="search" size={13} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--fg-subtle)' }} />
          <input className="input" placeholder={t('searchPart')} style={{ paddingLeft: 32, height: 38, fontSize: 13, width: '100%' }} value={search} onChange={e => setSearch(e.target.value)} />
        </div>

        <div className="ph-chip-scroller">
          {categoryFilterOptions().map(f => (
            <button key={f} className={'ph-chip-btn ' + (filter === f ? 'active' : '')} onClick={() => setFilter(f)}>
              {f === 'all' ? t('filterAll') : categoryName(f, t)}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {!loadedOnce && <PhoneListSkeleton rows={5} />}
          {loadedOnce && items.map(r => {
            const open = openId === r.id;
            const trendUp = r.trend > 0.005;
            const trendDown = r.trend < -0.005;
            const trendColor = trendUp ? 'var(--pos)' : trendDown ? 'var(--neg)' : 'var(--fg-subtle)';
            const hasTarget = r.target != null && r.maxBuy != null;
            const onTarget = hasTarget && r.target! <= r.maxBuy!;
            // Max buy is derived from last_price first, and most SKUs have no
            // avg_sell, so showing avgSell alone left the headline blank.
            const sell = r.lastPrice ?? r.avgSell;
            return (
              <div key={r.id} className="ph-inv-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 0, padding: 0, cursor: 'pointer' }} onClick={() => setOpenId(open ? null : r.id)}>
                <div style={{ padding: 12, display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                  <div className="ph-inv-thumb" style={{
                    background: r.category === 'RAM' ? 'var(--info-soft)'
                              : r.category === 'SSD' ? 'var(--pos-soft)'
                              : r.category === 'HDD' ? 'oklch(0.96 0.04 295)'
                              : 'var(--warn-soft)',
                    color: r.category === 'RAM' ? 'oklch(0.45 0.13 250)'
                         : r.category === 'SSD' ? 'var(--accent-strong)'
                         : r.category === 'HDD' ? 'oklch(0.45 0.16 295)'
                         : 'oklch(0.45 0.13 75)',
                  }}>
                    <Icon name={r.category === 'RAM' ? 'chip' : (r.category === 'SSD' || r.category === 'HDD') ? 'drive' : 'box'} size={16} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, lineHeight: 1.3, overflowWrap: 'anywhere' }}>{r.label}</div>
                    {r.partNumber && (
                      <div className="mono" style={{ fontSize: 11.5, color: 'var(--fg-muted)', marginTop: 3, overflowWrap: 'anywhere' }}>{r.partNumber}</div>
                    )}
                    {r.sub && (
                      <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.sub}</div>
                    )}
                    <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>
                      {t('mktCardUpdated', { rel: relTime(r.updatedAt, locale) })}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('sellPrice')}</div>
                    <div className="mono" style={{ fontSize: 14, fontWeight: 600, color: 'var(--pos)' }}>{fmtUSD(sell, locale)}</div>
                    <div style={{ fontSize: 10.5, color: trendColor, display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                      <Icon name={trendUp ? 'arrowUp' : trendDown ? 'arrowDown' : 'minus'} size={9} />
                      {Math.abs(r.trend * 100).toFixed(1)}%
                    </div>
                  </div>
                </div>

                <div style={{
                  margin: '0 12px 12px', padding: '8px 10px',
                  background: 'color-mix(in oklch, var(--accent) 8%, transparent)',
                  border: '1px dashed color-mix(in oklch, var(--accent) 35%, transparent)',
                  borderRadius: 8,
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                }}>
                  <span style={{ fontSize: 11, color: 'var(--accent-strong)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    {t('maxBuy')}
                  </span>
                  <span className="mono" style={{ fontSize: 14, fontWeight: 600, color: 'var(--accent-strong)' }}>≤ {fmtUSD(r.maxBuy, locale)}</span>
                </div>

                {open && (
                  <div style={{ borderTop: '1px solid var(--border)', padding: 12, background: 'var(--bg-soft)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                      <span style={{ color: 'var(--fg-muted)' }}>{t('lastPaid')}</span>
                      <span className="mono" style={{ color: !hasTarget ? 'var(--fg-subtle)' : onTarget ? 'var(--pos)' : 'var(--neg)', fontWeight: 600 }}>
                        {fmtUSD(r.target, locale)} {hasTarget && (onTarget ? '✓' : '↑ over')}
                      </span>
                    </div>
                    {r.avgSell != null && r.avgSell !== sell && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                        <span style={{ color: 'var(--fg-muted)' }}>{t('mktAvgSellPrice')}</span>
                        <span className="mono">{fmtUSD(r.avgSell, locale)}</span>
                      </div>
                    )}
                    {r.ebaySold.price != null && r.ebaySold.url && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                        <span style={{ color: 'var(--fg-muted)' }}>{t('mktColEbaySold')}</span>
                        <a className="mono" href={r.ebaySold.url} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
                          {fmtUSD(r.ebaySold.price, locale)}
                        </a>
                      </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                      <span style={{ color: 'var(--fg-muted)' }}>{t('rangeSeen')}</span>
                      <span className="mono">{fmtUSD0(r.low, locale)} – {fmtUSD0(r.high, locale)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                      <span style={{ color: 'var(--fg-muted)' }}>{t('status')}</span>
                      <span className="mono">{t('units', { n: r.stock })}</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>
                      {t('updatedRel', { rel: relTime(r.updatedAt, locale), s: r.samples })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {loadedOnce && items.length < total && (
            <button type="button" className="btn" style={{ alignSelf: 'center', marginTop: 4 }}
              disabled={loadingMore} onClick={() => { void loadMore(); }}>
              {t('webSubLoadMore')}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
