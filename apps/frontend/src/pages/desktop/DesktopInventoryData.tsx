import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useT } from '../../lib/i18n';
import { api } from '../../lib/api';
import { usePersisted } from '../../lib/listMemory';
import { handleFetchError } from '../../lib/errorToast';
import { categoryFilterOptions } from '../../lib/lookups';
import { loadWarehouses } from '../../lib/warehouses';
import { fmt0, fmtUSD } from '../../lib/format';
import { Icon } from '../../components/Icon';
import { RouteLink } from '../../components/RouteLink';
import type { Warehouse } from '../../lib/types';
import {
  INVENTORY_DATA_GROUPS, INVENTORY_DATA_STATUSES, inventoryDataQuery, inventoryDataFigures, groupShare,
  type InventoryData, type InventoryDataFilters, type InventoryDataGroupBy,
} from '../../lib/inventoryData';

const NO_FILTERS: InventoryDataFilters = { category: 'all', warehouse: 'all', status: 'stock', purchaser: 'all', search: '' };

// The axes whose rows are themselves a filter: clicking one narrows the page
// to it. Brand and condition have no filter of their own, and a PO row opens
// the PO instead.
const FILTER_OF_GROUP: Partial<Record<InventoryDataGroupBy, keyof InventoryDataFilters>> = {
  category: 'category', warehouse: 'warehouse', status: 'status', purchaser: 'purchaser',
};

export function DesktopInventoryData() {
  const { t, locale } = useT();
  const [filters, setFilters] = usePersisted<InventoryDataFilters>('desktop.inventoryData.filters', NO_FILTERS);
  const [groupBy, setGroupBy] = usePersisted<InventoryDataGroupBy>('desktop.inventoryData.groupBy', 'category');
  const [data, setData] = useState<InventoryData | null>(null);
  const [busy, setBusy] = useState(false);
  const [whs, setWhs] = useState<Warehouse[]>([]);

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

  const set = <K extends keyof InventoryDataFilters>(k: K, v: InventoryDataFilters[K]) =>
    setFilters(f => ({ ...f, [k]: v }));
  const filtered = (Object.keys(NO_FILTERS) as (keyof InventoryDataFilters)[])
    .some(k => filters[k] !== NO_FILTERS[k]);

  const figures = useMemo(() => (data ? inventoryDataFigures(data.totals) : null), [data]);
  const money = (n: number | null) => fmtUSD(n, locale);

  const groupLabel = (g: InventoryDataGroupBy) => t('invDataGroup_' + g);
  const filterKey = FILTER_OF_GROUP[groupBy];
  // The breakdown answers for the axis it was asked with; while a new axis
  // loads, the rows on screen still belong to the old one.
  const shownGroup = data?.groupBy ?? groupBy;

  return (
    <div className="an-shell ivd">
      <div className="an-title">
        <div>
          <h1>{t('invDataTitle')}</h1>
          <p className="an-desc">{t('invDataSubtitle')}</p>
        </div>
      </div>

      <div className="an-card ivd-filters">
        <div className="seg" role="group" aria-label={t('invDataFilterCategory')}>
          {categoryFilterOptions().map(c => (
            <button key={c} className={filters.category === c ? 'active' : ''} aria-pressed={filters.category === c}
              onClick={() => set('category', c)}>
              {c === 'all' ? t('filterAllCats') : c}
            </button>
          ))}
        </div>
        <label className="an-field"><span>{t('invDataFilterWarehouse')}</span>
          <select className="select sm" value={filters.warehouse} onChange={e => set('warehouse', e.target.value)}>
            <option value="all">{t('invDataAll')}</option>
            {whs.map(w => <option key={w.id} value={w.id}>{w.short ?? w.id}</option>)}
          </select>
        </label>
        <label className="an-field"><span>{t('invDataFilterStatus')}</span>
          <select className="select sm" value={filters.status} onChange={e => set('status', e.target.value)}>
            <option value="stock">{t('invDataStatusStock')}</option>
            <option value="stock+sold">{t('invDataStatusWithSold')}</option>
            {INVENTORY_DATA_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="an-field"><span>{t('invDataFilterPurchaser')}</span>
          <select className="select sm" value={filters.purchaser} onChange={e => set('purchaser', e.target.value)}>
            <option value="all">{t('invDataAll')}</option>
            {(data?.purchasers ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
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

      {!data || !figures ? (
        <div className="an-loading">…</div>
      ) : (
        <div className={busy ? 'ivd-busy' : undefined}>
          <div className="an-kpis ivd-kpis">
            <Kpi lead label={t('invDataTotalCost')} value={money(data.totals.cost)}
              sub={filtered ? t('invDataMatchingFilters') : t('invDataAllStock')} />
            <Kpi label={t('invDataUnits')} value={fmt0(data.totals.units, locale)}
              sub={t('invDataLotsPos', { lots: fmt0(data.totals.lots, locale), pos: fmt0(data.totals.pos, locale) })} />
            <Kpi label={t('invDataAvgUnitCost')} value={money(figures.avgUnitCost)} sub={t('invDataPerUnit')} />
            <Kpi label={t('invDataExpectedSell')} value={money(data.totals.sell)}
              sub={data.totals.unpriced_units > 0
                ? t('invDataUnpriced', { n: fmt0(data.totals.unpriced_units, locale) })
                : t('invDataAllPriced')} />
            <Kpi label={t('invDataProjectedProfit')} value={money(figures.projectedProfit)}
              sub={figures.margin == null ? t('invDataOnPriced')
                : t('invDataMarginOnPriced', { pct: figures.margin.toFixed(1) })} />
          </div>
          {data.totals.uncosted_units > 0 && (
            <div className="ivd-note">
              <Icon name="info" size={13} /> {t('invDataUncosted', { n: fmt0(data.totals.uncosted_units, locale) })}
            </div>
          )}

          <div className="card">
            <div className="card-head" style={{ flexWrap: 'wrap', gap: 12 }}>
              <strong>{t('invDataBreakdown')}</strong>
              <div className="seg" role="group" aria-label={t('invDataBreakdown')}>
                {INVENTORY_DATA_GROUPS.map(g => (
                  <button key={g} className={groupBy === g ? 'active' : ''} aria-pressed={groupBy === g}
                    onClick={() => setGroupBy(g)}>
                    {groupLabel(g)}
                  </button>
                ))}
              </div>
            </div>
            {data.groups.length === 0 ? (
              <div className="an-empty">{t('invDataEmpty')}</div>
            ) : (
              <div className="table-scroll ivd-scroll">
                <table className="table">
                  <thead><tr>
                    <th>{groupLabel(shownGroup)}</th>
                    <th className="num">{t('invDataColLots')}</th>
                    <th className="num">{t('invDataColUnits')}</th>
                    <th className="num">{t('invDataColCost')}</th>
                    <th>{t('invDataColShare')}</th>
                    <th className="num">{t('invDataColAvg')}</th>
                    <th className="num">{t('invDataColSell')}</th>
                  </tr></thead>
                  <tbody>
                    {data.groups.map(g => {
                      const share = groupShare(g.cost, data.totals.cost);
                      const name = g.label || t('invDataNotRecorded');
                      return (
                        <tr key={g.key} className="row-hover">
                          <td>
                            {shownGroup === 'po'
                              ? <RouteLink to={'/purchase-orders/' + encodeURIComponent(g.key)} className="mono rec-link">{name}</RouteLink>
                              : filterKey && shownGroup === groupBy
                                ? <button type="button" className="ivd-rowbtn" title={t('invDataFilterTo', { name })}
                                    onClick={() => set(filterKey, g.key)}>{name}</button>
                                : <span className={g.label ? undefined : 'muted'}>{name}</span>}
                          </td>
                          <td className="num">{fmt0(g.lots, locale)}</td>
                          <td className="num">{fmt0(g.units, locale)}</td>
                          <td className="num"><strong>{money(g.cost)}</strong></td>
                          <td>
                            <div className="ivd-share">
                              <div className="an-sbar"><i style={{ width: share + '%' }} /></div>
                              <span>{share.toFixed(1)}%</span>
                            </div>
                          </td>
                          <td className="num">{money(g.units ? g.cost / g.units : null)}</td>
                          <td className="num">
                            {g.sell > 0 ? money(g.sell) : <span className="muted">—</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot><tr>
                    <td>{data.groupCount > data.groups.length
                      ? t('invDataTotalCapped', { shown: data.groups.length, n: data.groupCount })
                      : t('invDataTotalRow')}</td>
                    <td className="num">{fmt0(data.totals.lots, locale)}</td>
                    <td className="num">{fmt0(data.totals.units, locale)}</td>
                    <td className="num"><strong>{money(data.totals.cost)}</strong></td>
                    <td />
                    <td className="num">{money(figures.avgUnitCost)}</td>
                    <td className="num">{money(data.totals.sell)}</td>
                  </tr></tfoot>
                </table>
              </div>
            )}
          </div>
          <div className="an-crumb an-foot">ⓘ {t('invDataFootnote')}</div>
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, sub, lead }: { label: string; value: string; sub: ReactNode; lead?: boolean }) {
  return (
    <div className={'an-card an-kpi' + (lead ? ' ivd-lead' : '')}>
      <div className="an-l">{label}</div>
      <div className="an-v">{value}</div>
      <div className="an-s">{sub}</div>
    </div>
  );
}
