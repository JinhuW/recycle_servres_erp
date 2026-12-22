import { Fragment, useState } from 'react';
import { Icon } from '../../components/Icon';
import { ImageLightbox } from '../../components/ImageLightbox';
import { RecordLink } from '../../components/RecordLink';
import { SortTh, type SortState } from '../../components/SortTh';
import { poLinePath } from '../../lib/route';
import { fmtUSD, fmtUSD0, fmtDateShort } from '../../lib/format';
import { statusTone } from '../../lib/status';
import { useT } from '../../lib/i18n';
import { categoryName, poStatusLabel } from '../../lib/orderPresentation';
import { SerialNumbers } from '../../components/SerialNumbers';
import type { EbayLink } from '../../lib/api';
import { EbayChips } from './ebay/EbayChips';
import { SendToEbayButton } from './ebay/SendToEbayButton';
import { lineSpecLabel } from '../../lib/lineGroups';
import { splitLotLetters } from '../../lib/productNo';
import { PrintStockLabelButton } from './LabelPrint';
import { isInventorySortCol, productLabel, productSpec, sortProductGroups, type InventorySortCol } from '@recycle-erp/shared';

export type ProductLot = {
  id: string;
  order_id: string;
  // The lot's # on its PO's page. Absent from a backend older than this bundle.
  po_line_no?: number | null;
  created_at: string;
  // When the lot's PO was handed off. Absent from a backend older than this bundle.
  collected_at?: string;
  user_name: string;
  user_initials: string;
  unit_cost?: number;
  sell_price: number | null;
  condition: string;
  health: number | null;
  warehouse_id: string | null;
  warehouse_short: string | null;
  qty: number;
  // Units committed elsewhere; absent without the sell-orders view.
  committed_qty?: number;
  status: string;
  image_url: string | null;
  serial_number: string | null;
  // Absent from a backend older than this bundle.
  part_number?: string | null;
  short_code?: string | null;
  // The lot's own spec, which can differ from its group's head. Absent from a
  // backend older than this bundle.
  brand?: string | null;
  capacity?: string | null;
  generation?: string | null;
  type?: string | null;
  classification?: string | null;
  rank?: string | null;
  speed?: string | null;
  interface?: string | null;
  form_factor?: string | null;
  description?: string | null;
  item_type?: string | null;
  rpm?: number | null;
  // The lot's eBay listings, ended ones left out. Absent without the eBay desk.
  ebay?: EbayLink[];
};

export type ProductGroup = {
  key: string;
  // A RAM family's `M393A2K43BB1-CTD*` when its lots carry several part numbers.
  part_number: string | null;
  // Absent from a backend older than this bundle.
  part_numbers?: string[];
  short_codes?: (string | null)[];
  category: string;
  brand: string | null;
  capacity: string | null;
  generation: string | null;
  type: string | null;
  classification: string | null;
  rank: string | null;
  speed: string | null;
  interface: string | null;
  form_factor: string | null;
  description: string | null;
  item_type: string | null;
  rpm: number | null;
  mixed_spec: boolean;
  qty: number;
  qty_in_transit: number;
  qty_in_stock: number;
  // Units committed sell orders and live listings hold; not in stock to take.
  qty_held?: number;
  qty_reviewing: number;
  lot_count: number;
  po_count: number;
  unit_cost_min?: number;
  unit_cost_max?: number;
  unit_cost_avg?: number;
  sell_price: number | null;
  warehouses: string[];
  // Where its in-transit lots are headed; they count there only once received.
  // Absent from a backend older than this bundle.
  transit_to?: string[];
  created_at: string;
  // The newest of its lots' collected_at. Absent from a backend older than this bundle.
  collected_at?: string;
  submitters: string[];
  lines: ProductLot[];
};

// Subset of the flat-view column toggles that have a grouped-view analogue.
// Columns with no analogue (id/date/profit/margin/submitter) are lot-level
// only and simply aren't part of the grouped table.
type GroupedColVis = {
  category: boolean;
  partNumber: boolean;
  qty: boolean;
  warehouse: boolean;
  sellPrice: boolean;
  condition: boolean;
  totalCost: boolean;
  margin: boolean;
};

type Props = {
  groups: ProductGroup[];
  showCost: boolean;
  /** Every lot is listed, not only the reader's own: they can be picked as a set. */
  seesStock: boolean;
  seesEbay: boolean;
  mayWork: boolean;
  sort: SortState;
  onSort: (col: string) => void;
  cols: GroupedColVis;
  selected: Set<string>;
  selectAllState: 'empty' | 'none' | 'some' | 'all';
  onToggleAll: () => void;
  onToggleLot: (id: string) => void;
  onToggleGroup: (g: ProductGroup) => void;
  onQuickView: (lotId: string) => void;
  onEditLot: (lotId: string) => void;
  /** A lot went to eBay from this table: its chips and free qty changed. */
  onEbaySent?: () => void;
  onLabelPrinted?: (name: string) => void;
};

const SELLABLE = new Set(['Reviewing', 'Done']);

const DAY_MS = 86_400_000;
const daysSince = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / DAY_MS));

// Short codes the lots never recorded say nothing; the row shows the known ones only.
export const knownShortCodes = (codes: readonly (string | null | undefined)[] | undefined): string[] =>
  [...new Set((codes ?? []).filter((c): c is string => !!c))];

// Margin on the sell price, against the average unit cost. Null when either is unknown.
export function groupMargin(g: Pick<ProductGroup, 'sell_price' | 'unit_cost_avg'>): number | null {
  if (g.sell_price == null || g.sell_price <= 0 || g.unit_cost_avg == null) return null;
  return (g.sell_price - g.unit_cost_avg) / g.sell_price;
}

// A lot's own spec where it has one (a "Mixed" group spans unrelated parts),
// else its group's.
const lotLabelSource = (g: ProductGroup, l: ProductLot) => ({
  category: g.category,
  brand: l.brand ?? g.brand, capacity: l.capacity ?? g.capacity, generation: l.generation ?? g.generation,
  type: l.type ?? g.type, classification: l.classification ?? g.classification, rank: l.rank ?? g.rank,
  speed: l.speed ?? g.speed, interface: l.interface ?? g.interface, form_factor: l.form_factor ?? g.form_factor,
  description: l.description ?? g.description, item_type: l.item_type ?? g.item_type, rpm: l.rpm ?? g.rpm,
  order_id: l.order_id, po_line_no: l.po_line_no, part_number: l.part_number ?? g.part_number,
  warehouse_short: l.warehouse_short, qty: l.qty,
});

const categoryChip = (c: string) =>
  c === 'RAM' ? 'info' : c === 'SSD' ? 'pos' : c === 'HDD' ? 'cool' : 'warn';

export function InventoryProductTable({
  groups, showCost, seesStock, seesEbay, mayWork, sort, onSort, cols, selected, selectAllState, onToggleAll,
  onToggleLot, onToggleGroup, onQuickView, onEditLot, onEbaySent, onLabelPrinted,
}: Props) {
  const { t, locale } = useT();
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [lightbox, setLightbox] = useState<string | null>(null);
  const toggleOpen = (key: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const sendButton = (g: ProductGroup, l: ProductLot) => (
    <SendToEbayButton
      lotId={l.id}
      lotRef={l.po_line_no != null ? `${l.order_id} #${l.po_line_no}` : l.order_id}
      spec={lineSpecLabel({ ...l, category: g.category }) ?? productLabel(g)}
      price={l.sell_price}
      onSent={onEbaySent}
    />
  );

  // The server already sent these sorted. Re-sorting what is here answers a
  // header click at once, and is a no-op once the refetch lands.
  const rows = sort.dir && isInventorySortCol(sort.col) ? sortProductGroups(groups, sort.col, sort.dir) : groups;
  const sortableTh = (col: InventorySortCol, label: string, align?: 'right', className?: string) => (
    <SortTh col={col} sort={sort} onSort={onSort} align={align} className={className}>{label}</SortTh>
  );

  // toggle(chevron+checkbox) + product + lots + last collected are always
  // shown; the rest follow the Columns menu toggles so the menu actually
  // affects the grouped view.
  const totalCols = 4
    + (cols.partNumber ? 1 : 0)
    + (cols.qty ? 1 : 0)
    + (cols.warehouse ? 1 : 0)
    + (showCost ? 1 : 0)
    + (showCost && cols.totalCost ? 1 : 0)
    + (cols.sellPrice ? 1 : 0)
    + (showCost && cols.margin ? 1 : 0)
    + (seesEbay ? 1 : 0);

  return (
    <>
    <table className="table inv-groups">
      <thead>
        <tr>
          <th style={{ width: 56 }}>
            {seesStock && (
              <input
                type="checkbox"
                aria-label={t('invSelectAllFilterTip')}
                // Aligned under the group checkboxes (13px chevron + 8px gap).
                style={{ marginLeft: 21 }}
                checked={selectAllState === 'all'}
                ref={(el) => { if (el) el.indeterminate = selectAllState === 'some'; }}
                disabled={selectAllState === 'empty'}
                title={selectAllState === 'empty' ? t('iptNoSellableLots') : t('invSelectAllFilterTip')}
                onChange={onToggleAll}
              />
            )}
          </th>
          {sortableTh('product', t('iptProduct'), undefined, 'inv-pin-product')}
          {cols.partNumber && sortableTh('partNumber', t('partNumber'))}
          {cols.qty && sortableTh('qty', t('qty'), 'right')}
          {sortableTh('lots', t('iptLots'))}
          {cols.warehouse && sortableTh('warehouses', t('iptWarehouses'))}
          {showCost && sortableTh('cost', t('unitCost'), 'right')}
          {showCost && cols.totalCost && <th className="num">{t('totalCost')}</th>}
          {cols.sellPrice && sortableTh('sell', t('mktLegendSell'), 'right')}
          {showCost && cols.margin && <th className="num" title={t('iptMarginTitle')}>{t('margin')}</th>}
          {sortableTh('collected', t('iptLastCollected'))}
          {seesEbay && <th style={{ minWidth: 220 }}>{t('ebColEbay')}</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((g) => {
          const isOpen = open.has(g.key);
          const pns = g.part_numbers ?? [];
          const manyPns = pns.length > 1;
          const sellableLots = g.lines.filter((l) => SELLABLE.has(l.status));
          const letters = isOpen ? splitLotLetters(g.lines) : new Map<string, string>();
          const allSelected = sellableLots.length > 0 && sellableLots.every((l) => selected.has(l.id));
          return (
            <Fragment key={g.key}>
              <tr
                className={'row-hover' + (allSelected ? ' row-selected' : '')}
                style={{ cursor: 'pointer' }}
                onClick={() => toggleOpen(g.key)}
              >
                <td>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <Icon name="chevronDown" size={13} style={{
                      transition: 'transform 0.15s',
                      transform: isOpen ? 'rotate(180deg)' : 'none',
                      color: 'var(--fg-subtle)',
                    }} />
                    <input
                      type="checkbox"
                      aria-label={t('iptSelectAllLots')}
                      checked={allSelected}
                      disabled={sellableLots.length === 0}
                      title={sellableLots.length === 0 ? t('iptNoSellableLots') : t('iptSelectAllSellable')}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => onToggleGroup(g)}
                    />
                  </div>
                </td>
                <td className="inv-pin-product">
                  <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                    {cols.category && (
                      <span className={'chip ' + categoryChip(g.category)} style={{ fontSize: 10.5 }}>
                        {categoryName(g.category, t)}
                      </span>
                    )}
                    {productLabel(g)}
                    {g.mixed_spec && (
                      <span className="chip warn" title={t('iptSpecsVary')} style={{ fontSize: 10 }}>
                        {t('iptMixed')}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--fg-subtle)', marginTop: 2, whiteSpace: 'nowrap' }}>
                    {productSpec(g)}
                    {g.category === 'RAM' && knownShortCodes(g.short_codes).length > 0 && (
                      <>
                        {' · '}{t('ramShortCode')}: <span className="mono">{knownShortCodes(g.short_codes).join(', ')}</span>
                      </>
                    )}
                  </div>
                </td>
                {cols.partNumber && (
                  <td className="mono muted" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }} title={manyPns ? pns.join('\n') : undefined}>
                    {g.part_number ?? '—'}
                    {manyPns && (
                      <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', marginTop: 2 }}>
                        {t('iptPartNumbersN', { n: pns.length })}
                      </div>
                    )}
                  </td>
                )}
                {cols.qty && (
                  <td className="num">
                    <div className="mono" style={{ fontWeight: 600 }}>{g.qty}</div>
                    <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', marginTop: 2, whiteSpace: 'nowrap' }}>
                      {[
                        g.qty_in_stock ? t('iptInStockN', { n: g.qty_in_stock }) : null,
                        g.qty_in_transit ? t('iptInTransitN', { n: g.qty_in_transit }) : null,
                        g.qty_reviewing ? t('iptReviewingN', { n: g.qty_reviewing }) : null,
                        g.qty_held ? t('iptHeldN', { n: g.qty_held }) : null,
                      ].filter(Boolean).join(' · ')}
                    </div>
                  </td>
                )}
                <td className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                  {t('iptLotsN', { n: g.lot_count })} · {t('iptPosN', { n: g.po_count })}
                </td>
                {cols.warehouse && (
                  <td className="muted" style={{ fontSize: 12 }}>
                    {g.warehouses.length ? g.warehouses.join(', ') : (g.transit_to?.length ? null : '—')}
                    {g.transit_to?.length ? (
                      <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', marginTop: 2, whiteSpace: 'nowrap' }}>
                        {t('iptTransitTo', { wh: g.transit_to.join(', ') })}
                      </div>
                    ) : null}
                  </td>
                )}
                {showCost && (
                  <td className="num mono muted">
                    {g.unit_cost_min === g.unit_cost_max
                      ? fmtUSD(g.unit_cost_avg ?? 0, locale)
                      : `${fmtUSD0(g.unit_cost_min ?? 0, locale)}–${fmtUSD0(g.unit_cost_max ?? 0, locale)}`}
                  </td>
                )}
                {showCost && cols.totalCost && (
                  <td className="num mono">{fmtUSD0((g.unit_cost_avg ?? 0) * g.qty, locale)}</td>
                )}
                {cols.sellPrice && (
                  <td className="num mono">
                    {g.sell_price == null ? <span className="muted">—</span> : fmtUSD(g.sell_price, locale)}
                  </td>
                )}
                {showCost && cols.margin && (() => {
                  const m = groupMargin(g);
                  return (
                    <td className="num mono" style={{ color: m == null ? undefined : m < 0 ? 'var(--neg)' : undefined }}>
                      {m == null ? <span className="muted">—</span> : `${(m * 100).toFixed(1)}%`}
                    </td>
                  );
                })()}
                <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                  {g.collected_at ? (
                    <>
                      <div>{fmtDateShort(g.collected_at, locale)}</div>
                      <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', marginTop: 2 }}>
                        {t('iptCollectedDaysAgo', { n: daysSince(g.collected_at) })}
                      </div>
                    </>
                  ) : <span className="muted">—</span>}
                </td>
                {seesEbay && (
                  <td>
                    <div className="eb-cell">
                      <EbayChips links={g.lines.some(l => l.ebay) ? g.lines.flatMap(l => l.ebay ?? []) : undefined} />
                      {/* One sellable lot: send it from here. Several: from each lot's row. */}
                      {mayWork && sellableLots.length === 1 && sendButton(g, sellableLots[0])}
                    </div>
                  </td>
                )}
              </tr>

              {isOpen && (
                <tr>
                  <td colSpan={totalCols} style={{ background: 'var(--bg-soft)', padding: 16 }}>
                    <div style={{
                      fontSize: 11.5, color: 'var(--fg-subtle)', textTransform: 'uppercase',
                      letterSpacing: '0.06em', fontWeight: 600, marginBottom: 8,
                    }}>
                      {t('iptLotsIn', { name: productLabel(g) })}
                    </div>
                    <table className="table inv-lot-table" style={{
                      background: 'var(--bg-elev)', border: '1px solid var(--border)', borderRadius: 8,
                    }}>
                      <thead>
                        <tr>
                          <th style={{ width: 36 }} />
                          <th>{t('iptPO')}</th>
                          {manyPns && <th>{t('partNumber')}</th>}
                          <th>{t('date')}</th>
                          <th>{t('iptCollected')}</th>
                          <th>{t('iptBy')}</th>
                          {showCost && <th className="num">{t('unitCost')}</th>}
                          {cols.condition && <th>{t('condition')}</th>}
                          {cols.warehouse && <th>{t('warehouse')}</th>}
                          {cols.qty && <th className="num">{t('qty')}</th>}
                          <th>{t('status')}</th>
                          {seesEbay && <th>{t('ebColEbay')}</th>}
                          <th className="col-actions" style={{ width: 120 }}>{t('actions')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.lines.map((l) => {
                          const letter = letters.get(l.id);
                          const lotSellable = SELLABLE.has(l.status);
                          const lotSelected = selected.has(l.id);
                          return (
                            <tr key={l.id} className={lotSelected ? 'row-selected' : undefined}>
                              <td>
                                <input
                                  type="checkbox"
                                  aria-label={t('iptSelectLot')}
                                  checked={lotSelected}
                                  disabled={!lotSellable}
                                  title={lotSellable ? t(mayWork ? 'iptAddToSellOrder' : 'iptSelectLot') : t('iptCannotSell', { status: l.status })}
                                  onChange={() => onToggleLot(l.id)}
                                />
                              </td>
                              <td className="mono" style={{ fontSize: 11.5 }}>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                  {l.image_url && (
                                    <img
                                      src={l.image_url}
                                      alt={productLabel(g)}
                                      title={t('invQuickViewTooltip')}
                                      onClick={() => setLightbox(l.image_url)}
                                      style={{
                                        width: 32, height: 32, borderRadius: 6, objectFit: 'cover',
                                        border: '1px solid var(--border)', cursor: 'zoom-in', flexShrink: 0,
                                      }}
                                    />
                                  )}
                                  <span style={{ whiteSpace: 'nowrap' }}>
                                    <RecordLink to={poLinePath(l.order_id, l.po_line_no)} opens={!seesStock || undefined}>
                                      {l.order_id}
                                    </RecordLink>
                                    {l.po_line_no != null && (
                                      <span
                                        className="muted"
                                        style={{ marginLeft: 4 }}
                                        title={t('sodPoLineTitle', { po: l.order_id, n: l.po_line_no })}
                                      >
                                        #{l.po_line_no}{letter}
                                      </span>
                                    )}
                                  </span>
                                </span>
                                {g.category === 'RAM' && l.short_code && (
                                  <div style={{ marginTop: 4 }}>{t('ramShortCode')}: {l.short_code}</div>
                                )}
                                {l.serial_number && (
                                  <div style={{ marginTop: 5 }}>
                                    <SerialNumbers raw={l.serial_number} max={4} size={10.5} />
                                  </div>
                                )}
                              </td>
                              {manyPns && (
                                <td className="mono muted" style={{ fontSize: 11.5 }}>{l.part_number ?? '—'}</td>
                              )}
                              <td className="muted nowrap">{fmtDateShort(l.created_at, locale)}</td>
                              <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                                {l.collected_at ? fmtDateShort(l.collected_at, locale) : '—'}
                              </td>
                              <td>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  <div className="avatar sm" title={l.user_name}>{l.user_initials}</div>
                                  <span style={{ fontSize: 12 }}>{l.user_name.split(' ')[0]}</span>
                                </div>
                              </td>
                              {showCost && (
                                <td className="num mono muted">{fmtUSD(l.unit_cost ?? 0, locale)}</td>
                              )}
                              {cols.condition && (
                                <td>
                                  <span className="chip" style={{ fontSize: 11 }}>{l.condition}</span>
                                  {l.health != null && (
                                    <span className="muted" style={{ fontSize: 11, marginLeft: 6 }}>
                                      {l.health}%
                                    </span>
                                  )}
                                </td>
                              )}
                              {cols.warehouse && (
                                <td>
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                                    <Icon name="warehouse" size={11} style={{ color: 'var(--fg-subtle)' }} />
                                    {l.warehouse_short ?? '—'}
                                  </span>
                                </td>
                              )}
                              {cols.qty && (
                                <td className="num mono" style={{ fontWeight: 600 }}>
                                  {l.qty}
                                  {lotSellable && !!l.committed_qty && (
                                    <div className="inv-lot-held">{t('iptHeldN', { n: Math.min(l.qty, l.committed_qty) })}</div>
                                  )}
                                </td>
                              )}
                              <td><span className={'chip dot ' + statusTone(l.status)}>{poStatusLabel(l.status, t)}</span></td>
                              {seesEbay && (
                                <td>
                                  <div className="eb-cell">
                                    <EbayChips links={l.ebay} />
                                    {mayWork && lotSellable && sendButton(g, l)}
                                  </div>
                                </td>
                              )}
                              <td className="col-actions">
                                <div style={{ display: 'inline-flex', gap: 4 }}>
                                  <button
                                    className="btn icon sm"
                                    title={t('invQuickViewTooltip')}
                                    onClick={() => onQuickView(l.id)}
                                  >
                                    <Icon name="eye" size={12} />
                                  </button>
                                  {seesStock && (
                                    <PrintStockLabelButton
                                      lot={lotLabelSource(g, l)}
                                      onPrinted={onLabelPrinted}
                                    />
                                  )}
                                  <button
                                    className="btn icon sm"
                                    title={mayWork ? t('edit') : t('invOpenDetails')}
                                    onClick={() => onEditLot(l.id)}
                                  >
                                    <Icon name={mayWork ? 'edit' : 'arrow'} size={12} />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
    {lightbox && <ImageLightbox url={lightbox} onClose={() => setLightbox(null)} />}
    </>
  );
}
