import { useEffect, useState, type ReactNode } from 'react';
import { NO_WAREHOUSE } from '@recycle-erp/shared';
import { useT } from '../../lib/i18n';
import { categoryName } from '../../lib/orderPresentation';
import { api } from '../../lib/api';
import { usePersisted } from '../../lib/listMemory';
import { handleFetchError } from '../../lib/errorToast';
import { categoryFilterOptions } from '../../lib/lookups';
import { loadWarehouses } from '../../lib/warehouses';
import { fmt0, fmtUSD, fmtUSD0 } from '../../lib/format';
import { Icon } from '../../components/Icon';
import { RecordLink } from '../../components/RecordLink';
import { ViewOnlyNote } from '../../components/ViewOnlyNote';
import type { Warehouse } from '../../lib/types';
import {
  INVENTORY_DATA_AGES, INVENTORY_DATA_GROUPS, INVENTORY_DATA_STATUSES, NO_INVENTORY_DATA_FILTERS as NO_FILTERS,
  costSegments, inventoryDataQuery, pricedReturn, shareOf, unlistedWarehouse,
  type InventoryData, type InventoryDataFilters, type InventoryDataGroupBy,
} from '../../lib/inventoryData';

// The axes whose rows are themselves a filter: clicking one narrows the page
// to it. Brand and condition have no filter of their own, and a PO row opens
// the PO instead.
const FILTER_OF_GROUP: Partial<Record<InventoryDataGroupBy, keyof InventoryDataFilters>> = {
  category: 'category', warehouse: 'warehouse', status: 'status', purchaser: 'purchaser',
};

// The bar names this many groups and folds the rest into one closing segment;
// past five the slivers stop being readable as parts of a whole.
const BAR_SEGMENTS = 5;

// Which age bucket a lot's days fall in, as an index into INVENTORY_DATA_AGES.
const ageIndex = (days: number) => (days <= 30 ? 0 : days <= 60 ? 1 : days <= 90 ? 2 : days <= 180 ? 3 : 4);

export function DesktopInventoryData() {
  const { t, locale } = useT();
  const [filters, setFilters] = usePersisted<InventoryDataFilters>('desktop.inventoryData.filters.v2', NO_FILTERS);
  const [groupBy, setGroupBy] = usePersisted<InventoryDataGroupBy>('desktop.inventoryData.groupBy', 'category');
  const [data, setData] = useState<InventoryData | null>(null);
  const [busy, setBusy] = useState(false);
  const [whs, setWhs] = useState<Warehouse[] | null>(null);
  // Warehouse names the breakdown has shown. The list above carries only active
  // warehouses, and stock can still sit in an archived one.
  const [whNames, setWhNames] = useState<ReadonlyMap<string, string>>(new Map());

  useEffect(() => {
    let alive = true;
    loadWarehouses().then(items => { if (alive) setWhs(items); }).catch(handleFetchError);
    return () => { alive = false; };
  }, []);

  const query = inventoryDataQuery(filters, groupBy);
  // The last answer stays up while the next one loads, so the figures change
  // in place rather than blinking out on every keystroke in the search box.
  useEffect(() => {
    let alive = true;
    setBusy(true);
    const h = setTimeout(() => {
      api.get<InventoryData>('/api/inventory/data?' + query)
        .then(d => { if (alive) { setData(d); setBusy(false); } })
        .catch(err => { if (alive) { setBusy(false); handleFetchError(err); } });
    }, 200);
    return () => { alive = false; clearTimeout(h); };
  }, [query]);

  useEffect(() => {
    if (data?.groupBy !== 'warehouse') return;
    setWhNames(prev => {
      const next = new Map(prev);
      for (const g of data.groups) if (g.key && g.label) next.set(g.key, g.label);
      return next;
    });
  }, [data]);
  // A filter to a warehouse the list leaves out still needs its option, or the
  // select reads All while the page is filtered and All can't be picked.
  const archivedWh = unlistedWarehouse(filters.warehouse, whs);

  const set = <K extends keyof InventoryDataFilters>(k: K, v: InventoryDataFilters[K]) =>
    setFilters(f => ({ ...f, [k]: v }));
  const filtered = (Object.keys(NO_FILTERS) as (keyof InventoryDataFilters)[])
    .some(k => filters[k] !== NO_FILTERS[k]);

  const money = (n: number | null) => fmtUSD(n, locale);
  const money0 = (n: number | null) => fmtUSD0(n, locale);
  const num = (n: number) => fmt0(n, locale);
  const days = (n: number) => t('invDataDays', { n: num(n) });
  const pct = (n: number) => n.toFixed(1) + '%';
  const groupLabel = (g: InventoryDataGroupBy) => t('invDataGroup_' + g);
  const ageLabel = (k: string) => t('invDataAge_' + k);

  return (
    <div className="an-shell ivd">
      <div className="an-title">
        <div>
          <h1>{t('invDataTitle')}</h1>
          <p className="an-desc">{t('invDataSubtitle')}</p>
          <ViewOnlyNote access="inventory_data.view" />
        </div>
      </div>

      <div className="an-card ivd-filters">
        <div className="seg" role="group" aria-label={t('invDataFilterCategory')}>
          {categoryFilterOptions().map(c => (
            <button key={c} className={filters.category === c ? 'active' : ''} aria-pressed={filters.category === c}
              onClick={() => set('category', c)}>
              {c === 'all' ? t('filterAllCats') : categoryName(c, t)}
            </button>
          ))}
        </div>
        <label className="an-field"><span>{t('invDataFilterWarehouse')}</span>
          <select className="select sm" value={filters.warehouse} onChange={e => set('warehouse', e.target.value)}>
            <option value="all">{t('invDataAll')}</option>
            {(whs ?? []).map(w => <option key={w.id} value={w.id}>{w.short ?? w.id}</option>)}
            {archivedWh && (
              <option value={archivedWh}>{t('invDataArchivedWarehouse', { name: whNames.get(archivedWh) ?? archivedWh })}</option>
            )}
            <option value={NO_WAREHOUSE}>{t('invDataNotRecorded')}</option>
          </select>
        </label>
        <label className="an-field"><span>{t('invDataFilterStatus')}</span>
          <select className="select sm" value={filters.status} onChange={e => set('status', e.target.value)}>
            <option value="all">{t('invDataAll')}</option>
            {INVENTORY_DATA_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="an-field"><span>{t('invDataFilterPurchaser')}</span>
          <select className="select sm" value={filters.purchaser} onChange={e => set('purchaser', e.target.value)}>
            <option value="all">{t('invDataAll')}</option>
            {(data?.purchasers ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="an-field"><span>{t('invDataFilterAge')}</span>
          <select className="select sm" value={filters.age} onChange={e => set('age', e.target.value)}>
            <option value="all">{t('invDataAll')}</option>
            {INVENTORY_DATA_AGES.map(a => <option key={a} value={a}>{ageLabel(a)}</option>)}
          </select>
        </label>
        <div className="ivd-search">
          <Icon name="search" size={13} />
          <input
            className="input" value={filters.search} placeholder={t('invSearchPlaceholder')}
            aria-label={t('invSearchPlaceholder')}
            onChange={e => set('search', e.target.value)}
          />
        </div>
        {filtered && (
          <button type="button" className="btn ghost sm" onClick={() => setFilters(NO_FILTERS)}>
            {t('invDataReset')}
          </button>
        )}
      </div>

      {!data ? (
        <div className="an-loading">…</div>
      ) : (() => {
        const tt = data.totals;
        // The breakdown answers for the axis it was asked with; while a new
        // axis loads, the rows on screen still belong to the old one.
        const shownGroup = data.groupBy;
        const filterKey = shownGroup === groupBy ? FILTER_OF_GROUP[shownGroup] : undefined;
        const segs = costSegments(data.groups, tt.cost, BAR_SEGMENTS);
        const swatchOf = new Map(segs.filter(s => s.key !== '' || s.rest == null).map((s, i) => [s.key, i]));
        const ret = pricedReturn(tt);
        const pricedUnits = tt.units - tt.unpriced_units;
        const ageMax = Math.max(...data.ages.map(a => a.cost), 0);
        // The age chart keeps every bucket while one is chosen, so its shares
        // are of its own sum, which is the total before the age filter.
        const ageSum = data.ages.reduce((s, a) => s + a.cost, 0);
        const scale = Math.max(tt.priced_cost, tt.sell, 0);
        const shelfCost = tt.cost - tt.inbound_cost;
        const shelfUnits = tt.units - tt.inbound_units;

        return (
          <div className={busy ? 'ivd-busy' : undefined}>
            <section className="an-card ivd-hero" aria-label={t('invDataTotalCost')}>
              <div className="ivd-hero-main">
                <div className="ivd-cap">{filtered ? t('invDataTotalCostFiltered') : t('invDataTotalCost')}</div>
                <div className="ivd-total">{money(tt.cost)}</div>
                <div className="ivd-hero-sub">
                  {t('invDataLotsPos', { units: num(tt.units), lots: num(tt.lots), pos: num(tt.pos) })}
                  {tt.units > 0 && <> <span className="ivd-sep" aria-hidden="true" /> {t('invDataPerUnit', { cost: money(tt.cost / tt.units) })}</>}
                </div>
              </div>
              <dl className="ivd-facts">
                <Fact label={t('invDataShelf')} value={money0(shelfCost)}
                  sub={t('invDataUnitsShare', { units: num(shelfUnits), pct: pct(shareOf(shelfCost, tt.cost)) })} />
                <Fact label={t('invDataInbound')} value={money0(tt.inbound_cost)}
                  sub={t('invDataUnitsShare', { units: num(tt.inbound_units), pct: pct(shareOf(tt.inbound_cost, tt.cost)) })} />
                <Fact label={t('invDataAvgAge')} value={tt.cost > 0 ? days(tt.age_days) : '—'} sub={t('invDataAvgAgeSub')} />
                <Fact out label={t('invDataSold')} value={money0(tt.sold_cost)}
                  sub={t('invDataSoldSub', { units: num(tt.sold_units) })} />
              </dl>
            </section>

            {tt.units === 0 ? (
              <div className="an-card an-empty">
                <div>{t('invDataEmpty')}</div>
                {filtered && (
                  <button type="button" className="btn sm" style={{ marginTop: 12 }} onClick={() => setFilters(NO_FILTERS)}>
                    {t('invDataReset')}
                  </button>
                )}
              </div>
            ) : (<>
              <section className="an-card ivd-card">
                <header className="ivd-head">
                  <h2>{t('invDataWhere')}</h2>
                  <div className="seg" role="group" aria-label={t('invDataSplitBy')}>
                    {INVENTORY_DATA_GROUPS.map(g => (
                      <button key={g} className={groupBy === g ? 'active' : ''} aria-pressed={groupBy === g}
                        onClick={() => setGroupBy(g)}>
                        {groupLabel(g)}
                      </button>
                    ))}
                  </div>
                </header>
                <div className="ivd-bar" role="img"
                  aria-label={segs.map(s => `${s.rest ? t('invDataOthers', { n: s.rest }) : s.label || t('invDataNotRecorded')} ${pct(s.share)}`).join(', ')}>
                  {segs.map((s, i) => {
                    const name = s.rest ? t('invDataOthers', { n: s.rest }) : s.label || t('invDataNotRecorded');
                    return (
                      <div key={s.rest ? '\0rest' : s.key} className={'ivd-seg ' + (s.rest ? 'ivd-cx' : 'ivd-c' + i)}
                        style={{ width: s.share + '%' }} title={`${name} · ${money(s.cost)} · ${pct(s.share)}`}>
                        {s.share >= 9 && <><b>{name}</b><span>{pct(s.share)}</span></>}
                      </div>
                    );
                  })}
                </div>
                <div className="table-scroll ivd-scroll">
                  <table className="table">
                    <thead><tr>
                      <th>{groupLabel(shownGroup)}</th>
                      <th className="num">{t('invDataColLots')}</th>
                      <th className="num">{t('invDataColUnits')}</th>
                      <th className="num">{t('invDataColCost')}</th>
                      <th className="num">{t('invDataColShare')}</th>
                      <th className="num">{t('invDataColAvg')}</th>
                      <th className="num">{t('invDataColAge')}</th>
                      <th className="num">{t('invDataColSell')}</th>
                      <th className="num">{t('invDataColMargin')}</th>
                    </tr></thead>
                    <tbody>
                      {data.groups.map(g => {
                        const name = g.label || t('invDataNotRecorded');
                        const sw = swatchOf.get(g.key);
                        const margin = pricedReturn(g).margin;
                        return (
                          <tr key={g.key} className="row-hover">
                            <td>
                              <span className="ivd-name">
                                <i className={'ivd-sw ' + (sw == null ? 'ivd-cx' : 'ivd-c' + sw)} aria-hidden="true" />
                                {shownGroup === 'po'
                                  ? <RecordLink to={'/purchase-orders/' + encodeURIComponent(g.key)} className="mono rec-link">{name}</RecordLink>
                                  : filterKey
                                    ? <button type="button" className="ivd-rowbtn" title={t('invDataFilterTo', { name })}
                                        onClick={() => set(filterKey, filterKey === 'warehouse' && g.key === '' ? NO_WAREHOUSE : g.key)}>{name}</button>
                                    : <span className={g.label ? undefined : 'muted'}>{name}</span>}
                              </span>
                            </td>
                            <td className="num">{num(g.lots)}</td>
                            <td className="num">{num(g.units)}</td>
                            <td className="num"><strong>{money(g.cost)}</strong></td>
                            <td className="num">{pct(shareOf(g.cost, tt.cost))}</td>
                            <td className="num">{money(g.units ? g.cost / g.units : null)}</td>
                            <td className="num">{g.cost > 0 ? days(g.age_days) : '—'}</td>
                            <td className="num">{g.sell > 0 ? money(g.sell) : <span className="muted">—</span>}</td>
                            <td className="num">{margin == null ? <span className="muted">—</span>
                              : <span className={margin < 0 ? 'ivd-neg' : undefined}>{pct(margin)}</span>}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot><tr>
                      <td>{data.groupCount > data.groups.length
                        ? t('invDataTotalCapped', { shown: data.groups.length, n: data.groupCount })
                        : t('invDataTotalRow')}</td>
                      <td className="num">{num(tt.lots)}</td>
                      <td className="num">{num(tt.units)}</td>
                      <td className="num"><strong>{money(tt.cost)}</strong></td>
                      <td className="num">100%</td>
                      <td className="num">{money(tt.cost / tt.units)}</td>
                      <td className="num">{tt.cost > 0 ? days(tt.age_days) : '—'}</td>
                      <td className="num">{money(tt.sell)}</td>
                      <td className="num">{ret.margin == null ? '—' : pct(ret.margin)}</td>
                    </tr></tfoot>
                  </table>
                </div>
              </section>

              <div className="ivd-two">
                <section className="an-card ivd-card">
                  <header className="ivd-head">
                    <h2>{t('invDataAgeTitle')}</h2>
                    <span className="ivd-hint">{t('invDataAgeHint')}</span>
                  </header>
                  <div className="ivd-ages">
                    {data.ages.map((a, i) => {
                      const on = filters.age === a.key;
                      return (
                        <button key={a.key} type="button"
                          className={'ivd-age' + (on ? ' on' : filters.age !== 'all' ? ' off' : '')}
                          aria-pressed={on} onClick={() => set('age', on ? 'all' : a.key)}>
                          <span className="ivd-age-l">{ageLabel(a.key)}</span>
                          <span className="ivd-age-t">
                            <i className={'ivd-a' + i} style={{ width: (ageMax > 0 ? (a.cost / ageMax) * 100 : 0) + '%' }} />
                          </span>
                          <span className="ivd-age-v">{money0(a.cost)}</span>
                          <span className="ivd-age-p">{pct(shareOf(a.cost, ageSum))}</span>
                          <span className="ivd-age-n">{t('invDataLotsN', { n: num(a.lots) })}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="an-card ivd-card">
                  <header className="ivd-head">
                    <h2>{t('invDataReturnTitle')}</h2>
                    <span className="ivd-hint">
                      {t('invDataPricedOf', { priced: num(pricedUnits), units: num(tt.units) })}
                    </span>
                  </header>
                  {ret.profit == null ? (
                    <p className="ivd-blank">{t('invDataNothingPriced')}</p>
                  ) : (
                    <div className="ivd-ret">
                      <RetRow label={t('invDataRetCost')} value={money(tt.priced_cost)}
                        width={shareOf(tt.priced_cost, scale)} tone="cost" />
                      <RetRow label={t('invDataRetSell')} value={money(tt.sell)}
                        width={shareOf(tt.sell, scale)} tone="sell" />
                      <div className="ivd-ret-sum">
                        <div>
                          <div className="ivd-cap">{t('invDataProjectedProfit')}</div>
                          <div className={'ivd-ret-v' + (ret.profit < 0 ? ' ivd-neg' : '')}>{money(ret.profit)}</div>
                        </div>
                        <div>
                          <div className="ivd-cap">{t('invDataMargin')}</div>
                          <div className={'ivd-ret-v' + (ret.profit < 0 ? ' ivd-neg' : '')}>
                            {ret.margin == null ? '—' : pct(ret.margin)}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                  {tt.unpriced_units > 0 && (
                    <p className="ivd-flag">
                      <Icon name="info" size={13} />
                      {t('invDataUnpriced', { n: num(tt.unpriced_units), cost: money(tt.cost - tt.priced_cost) })}
                    </p>
                  )}
                  {tt.uncosted_units > 0 && (
                    <p className="ivd-flag">
                      <Icon name="info" size={13} />
                      {t('invDataUncosted', { n: num(tt.uncosted_units) })}
                    </p>
                  )}
                </section>
              </div>

              <section className="an-card ivd-card">
                <header className="ivd-head">
                  <h2>{t('invDataTopTitle')}</h2>
                  <span className="ivd-hint">
                    {t('invDataTopHint', { pct: pct(shareOf(data.topLots.reduce((s, l) => s + l.cost, 0), tt.cost)) })}
                  </span>
                </header>
                <div className="table-scroll ivd-scroll">
                  <table className="table">
                    <thead><tr>
                      <th>{t('invDataColLot')}</th>
                      <th>{t('invDataGroup_po')}</th>
                      <th>{t('invDataGroup_warehouse')}</th>
                      <th>{t('invDataGroup_status')}</th>
                      <th className="num">{t('invDataColUnits')}</th>
                      <th className="num">{t('invDataColUnitCost')}</th>
                      <th className="num">{t('invDataColCost')}</th>
                      <th className="num">{t('invDataColShare')}</th>
                      <th className="num">{t('invDataColAgeLot')}</th>
                    </tr></thead>
                    <tbody>
                      {data.topLots.map(l => (
                        <tr key={l.id} className="row-hover">
                          <td>
                            <RecordLink to={'/inventory/' + l.id} className="rec-link ivd-lot">
                              {l.label || l.part_number || l.category}
                            </RecordLink>
                            <div className="ivd-lot-sub">
                              {[l.category, l.label ? l.part_number : null].filter(Boolean).join(' · ')}
                            </div>
                          </td>
                          <td>
                            <RecordLink to={'/purchase-orders/' + encodeURIComponent(l.order_id)} className="mono rec-link">
                              {l.order_id} #{l.po_line_no}
                            </RecordLink>
                          </td>
                          <td>{l.warehouse || <span className="muted">—</span>}</td>
                          <td>{l.status}</td>
                          <td className="num">{num(l.units)}</td>
                          <td className="num">{money(l.unit_cost)}</td>
                          <td className="num"><strong>{money(l.cost)}</strong></td>
                          <td className="num">{pct(shareOf(l.cost, tt.cost))}</td>
                          <td className="num">
                            <span className={'ivd-agechip ivd-a' + ageIndex(l.age_days)}>{days(l.age_days)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>)}

            <p className="ivd-foot">{t('invDataFootnote')}</p>
          </div>
        );
      })()}
    </div>
  );
}

function Fact({ label, value, sub, out }: { label: string; value: string; sub: ReactNode; out?: boolean }) {
  return (
    <div className={'ivd-fact' + (out ? ' ivd-fact-out' : '')}>
      <dt>{label}</dt>
      <dd>
        <span className="ivd-fact-v">{value}</span>
        <span className="ivd-fact-s">{sub}</span>
      </dd>
    </div>
  );
}

function RetRow({ label, value, width, tone }: { label: string; value: string; width: number; tone: 'cost' | 'sell' }) {
  return (
    <div className="ivd-ret-row">
      <span className="ivd-ret-l">{label}</span>
      <span className="ivd-ret-t"><i className={'ivd-ret-' + tone} style={{ width: width + '%' }} /></span>
      <span className="ivd-ret-n">{value}</span>
    </div>
  );
}
