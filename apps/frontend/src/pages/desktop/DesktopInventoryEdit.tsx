import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from '../../components/Icon';
import { RouteLink } from '../../components/RouteLink';
import { RecordLink, linkedSentence } from '../../components/RecordLink';
import { useT } from '../../lib/i18n';
import { sellStatusLabel } from '../../lib/orderPresentation';
import type { Translate } from '../../lib/orderPresentation';
import { foundQty } from '../../lib/foundStock';
import { confirmDiscard, useUnsavedGuard } from '../../lib/unsavedGuard';
import { api, ApiError, lotEbayListings, type LotEbayListing } from '../../lib/api';
import { handleFetchError, showErrorDialog, showSuccessToast } from '../../lib/errorToast';
import { fmtUSD, fmtUSD0, fmtDate, relTime } from '../../lib/format';
import { lineSpecLabel } from '../../lib/lineGroups';
import {
  SPEC_FIELDS, inventoryEditPatch, type InventoryEditDraft as Draft, type SpecField,
} from '../../lib/inventoryEditPatch';
import { LINE_STATUSES, statusTone } from '../../lib/status';
import { sellOrderStatuses } from '../../lib/lookups';
import { useMarketLookup, type ResolvedMarketValue } from '../../lib/useMarketLookup';
import { RamShortCode } from '../../components/RamShortCode';
import { PartNumberField } from '../../components/PartNumberField';
import { usePartQuestion } from '../../components/RamPartCheck';
import { partQuestionKey, settlePartQuestion } from '../../lib/ramPartQuestion';
import { CatSelect, CatCombo } from './submit/LineFields';
import { allowedOptions, cascadePatch, chipMarkingCanon } from '@recycle-erp/shared';
import {
  CONDITIONS,
  RAM_BRANDS, RAM_CAP, RAM_GENERATIONS, RAM_DEVICE_TYPES, RAM_CLASS, RAM_RANK,
  SSD_BRANDS, SSD_CAP, SSD_INTERFACE, SSD_FORM,
  HDD_BRANDS, HDD_CAP, HDD_INTERFACE, HDD_FORM, HDD_RPM,
} from '../../lib/catalog';
import { FormSkeleton } from '../../components/Skeleton';
import { ActionsPanel, useRecordActions } from './actions/ActionsPanel';
import { ebayListingPath } from '../../lib/route';
import { Modal } from '../../components/Modal';
import { useCan, useMayWork, useStockMoney } from '../../lib/access';
import { ViewOnlyNote } from '../../components/ViewOnlyNote';
import { SendToEbayDialog } from './ebay/ListingRows';
import { PrintStockLabelButton } from './LabelPrint';

type DetailRow = {
  id: string;
  category: 'RAM' | 'SSD' | 'HDD' | 'Other';
  brand: string | null; capacity: string | null; type: string | null; generation: string | null;
  classification: string | null; rank: string | null; speed: string | null;
  interface: string | null; form_factor: string | null; description: string | null;
  part_number: string | null; chip_number: string | null; condition: string;
  item_type?: string | null;
  qty: number; unit_cost: number; sell_price: number | null;
  status: string;
  health: number | null;
  rpm: number | null;
  warehouse_short: string | null; warehouse_region: string | null;
  user_initials: string; user_name: string;
  created_at: string; order_id: string;
  product_no?: number;
  // Its PO is at Ready to Pay or later: qty and unit cost are frozen.
  order_closed_book?: boolean;
  // Held for a shipped sale on a PO back at Reviewing: frozen the same way.
  line_held?: boolean;
  // A $0 lot of units found beyond the lot it names.
  found_of?: string | null;
  found_note?: string | null;
};

type Event = {
  id: string;
  kind: string;
  detail: Record<string, unknown>;
  created_at: string;
  actor_name: string | null;
  actor_initials: string | null;
};

type Props = {
  itemId: string;
  onCancel: () => void;
  onSaved: () => void;
};

const KIND_ICON: Record<string, IconName> = {
  created: 'plus',
  edited:  'edit',
  status:  'flag',
  priced:  'tag',
  found:   'plus',
};

type Tab = 'details' | 'pricing' | 'history';

// `specOf` applies the draft's '' convention to the loaded row so the dirty
// check compares like with like; without it a NULL column reads as changed on
// every save.
const specOf = (item: DetailRow, f: SpecField): string =>
  (f === 'formFactor' ? item.form_factor : item[f]) ?? '';

// Peer inventory row (other lines sharing the same part_number). The /api/inventory
// list endpoint returns more fields than this — pick only what the stock card uses.
type PeerRow = {
  id: string;
  part_number: string | null;
  qty: number;
  status: string;
  warehouse_id: string | null;
  warehouse_short: string | null;
  warehouse_region: string | null;
};

type StockRow = {
  whId: string;
  whShort: string;
  whRegion: string;
  onHand: number;
  inTransit: number;
  reviewing: number;
  lines: number;
};

// Sell order that references this inventory line — drives the
// "Linked sell orders" card.
type LinkedSellOrder = {
  id: string;
  status: 'Draft' | 'Packing' | 'Shipped' | 'Awaiting payment' | 'Done' | 'Closed';
  created_at: string;
  customer_name: string | null;
  qty: number;
  unit_price: number;
};

// Subset of the /api/market row (RefPrice). Just what we render in the
// Market reference card.
type RefMatch = ResolvedMarketValue;

// A sell order's status chip, toned as the Sell orders page tones it.
const soTone = (s: string) => sellOrderStatuses.find(o => o.id === s)?.tone ?? 'muted';

export function DesktopInventoryEdit({ itemId, onCancel, onSaved }: Props) {
  const { t, locale } = useT();
  const recActions = useRecordActions('lot', itemId, { label: itemId });
  const [item, setItem] = useState<DetailRow | null>(null);
  const [events, setEvents] = useState<Event[]>([]);
  const [tab, setTab] = useState<Tab>('details');
  const [draft, setDraft] = useState<Draft | null>(null);
  const initialRef = useRef<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  // The part # disagreements "keep as entered" let stand, seeded with the
  // ones the line was saved with: those were that save's to ask about.
  const [partKept, setPartKept] = useState<string | null>(null);
  const partQ = usePartQuestion();

  const [peers, setPeers] = useState<PeerRow[]>([]);
  const [linkedSellOrders, setLinkedSellOrders] = useState<LinkedSellOrder[]>([]);
  // When the backend rejects a qty/status change because the line is committed
  // to an open sell order, render an inline workflow banner that names the
  // blocking orders. Cleared at the start of each save attempt.
  const [blocked, setBlocked] = useState<{ orders: LinkedSellOrder[]; fields: string[] } | null>(null);
  const can = useCan();
  // Without the whole stock in view the lot is the reader's own, and stays
  // theirs to edit as far as the route lets them.
  const seesStock = can('inventory.view');
  const mayManage = useMayWork('inventory.view');
  const mayWork = mayManage || !seesStock;
  const seesSales = seesStock && can('sellorders.view');
  const seesEbay = seesStock && can('ebay.view');
  const showsMoney = useStockMoney().price;
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    api.get<{ item: DetailRow; events: Event[] }>(`/api/inventory/${itemId}`)
      .then(r => {
        if (!alive) return;
        setItem(r.item);
        setEvents(r.events);
        const d: Draft = {
          partNumber: r.item.part_number ?? '',
          chipNumber: r.item.chip_number ?? '',
          condition: r.item.condition,
          qty: String(r.item.qty),
          unitCost: String(r.item.unit_cost),
          sellPrice: r.item.sell_price != null ? String(r.item.sell_price) : '',
          status: r.item.status,
          health: r.item.health != null ? String(r.item.health) : '',
          rpm: r.item.rpm != null ? String(r.item.rpm) : '',
          ...Object.fromEntries(SPEC_FIELDS.map(f => [f, specOf(r.item, f)])) as Record<SpecField, string>,
        };
        setDraft(d);
        initialRef.current = d;
        setPartKept(partQuestionKey({ ...d, category: r.item.category }));
      })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, [itemId, reload]);

  // Peers: other inventory lines that share this part_number. Drives the
  // "Stock across warehouses" aggregation. /api/inventory?q= does a LIKE on
  // part_number — filter client-side for exact match.
  useEffect(() => {
    const pn = item?.part_number;
    if (!pn) { setPeers([]); return; }
    let alive = true;
    api.get<{ items: PeerRow[] }>(`/api/inventory?q=${encodeURIComponent(pn)}`)
      .then(r => { if (alive) setPeers(r.items.filter(p => p.part_number === pn)); })
      .catch(err => {
        if (alive) setPeers([]);
        handleFetchError(err);
      });
    return () => { alive = false; };
  }, [item?.part_number]);

  // Market reference for this part, through the shared lookup. The old `?q=`
  // call was a SUBSTRING search narrowed client-side, and its `?? items[0]`
  // fallback rendered a DIFFERENT part's prices whenever the exact match was
  // not on the page — editing `720-CT` quietly showed `M720-CTX`.
  const resolveMarketValue = useMarketLookup([showsMoney ? item?.part_number : null]);
  const refMatch = resolveMarketValue(item?.part_number);

  // The lot's eBay listings, and what of it is still free to send: its qty
  // less what sell orders and eBay listings already hold.
  const [ebayListings, setEbayListings] = useState<LotEbayListing[]>([]);
  const [sellable, setSellable] = useState<number | null>(null);
  const [ebayReload, setEbayReload] = useState(0);
  const [sendingToEbay, setSendingToEbay] = useState(false);
  useEffect(() => {
    if (!seesEbay) return;
    let alive = true;
    lotEbayListings(itemId)
      .then(r => { if (alive) setEbayListings(r.items); })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, [itemId, ebayReload, seesEbay]);
  useEffect(() => {
    if (!mayWork) return;
    let alive = true;
    api.post<{ items: { qty: number; committed_qty?: number }[] }>('/api/inventory/rows', { ids: [itemId] })
      .then(r => {
        if (!alive) return;
        const row = r.items[0];
        // No row: the lot isn't sellable (in transit, sold, archived).
        setSellable(row ? Math.max(0, row.qty - (row.committed_qty ?? 0)) : 0);
      })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, [itemId, ebayReload, mayWork]);

  // Sell orders that drew from this inventory line.
  useEffect(() => {
    if (!seesSales) return;
    let alive = true;
    api.get<{ items: LinkedSellOrder[] }>(`/api/inventory/${itemId}/sell-orders`)
      .then(r => { if (alive) setLinkedSellOrders(r.items); })
      .catch(err => {
        if (alive) setLinkedSellOrders([]);
        handleFetchError(err);
      });
    return () => { alive = false; };
  }, [itemId, seesSales]);

  // Before the early return, so the hook order is stable. The page computed
  // `dirty` but never told the shared guard: a sidebar link, Back, a reload
  // or the layout switch dropped an edited price without the confirmation
  // the PO and sell-order editors give.
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(initialRef.current);
  useUnsavedGuard(dirty);
  const cancel = () => { void confirmDiscard().then((ok) => { if (ok) onCancel(); }); };

  if (!item || !draft) {
    return (
      <div style={{ padding: '24px 28px', maxWidth: 720 }}>
        <FormSkeleton fields={8} />
      </div>
    );
  }

  // Its PO is archived: the line is out of stock and the backend refuses
  // every edit until the PO is unarchived.
  const archived = item.status === 'Archived';
  // The same spec cascade as the PO line forms: a Class its Type rules out is
  // fixed or cleared, and the diff-only save carries those fields along.
  const set = (patch: Partial<Draft>) =>
    setDraft(prev => ({ ...prev!, ...cascadePatch(item.category, prev!, patch) }));

  const qty = Number(draft.qty) || 0;
  const unitCost = Number(draft.unitCost) || 0;
  const sellPrice = Number(draft.sellPrice) || 0;
  const revenue = qty * sellPrice;
  const cost    = qty * unitCost;
  const profit  = revenue - cost;
  const margin  = revenue > 0 ? (profit / revenue) * 100 : 0;
  const lossy   = sellPrice > 0 && sellPrice < unitCost;

  const cat = item.category;
  const itemTitle = lineSpecLabel(item) ?? (item.description ?? 'Inventory item');
  // How the PO page and the label name this lot; its uuid means nothing to anyone.
  const lotRef = item.product_no != null ? `${item.order_id} #${item.product_no}` : item.order_id;

  // Aggregate peers by warehouse for the Stock card.
  const stock = (() => {
    if (peers.length === 0) return null;
    const byWh = new Map<string, StockRow>();
    for (const p of peers) {
      const wid = p.warehouse_id ?? '_unknown';
      const row = byWh.get(wid) ?? {
        whId: wid, whShort: p.warehouse_short ?? '—', whRegion: p.warehouse_region ?? '',
        onHand: 0, inTransit: 0, reviewing: 0, lines: 0,
      };
      row.lines += 1;
      if (p.status === 'Done') row.onHand += p.qty;
      else if (p.status === 'Reviewing') { row.onHand += p.qty; row.reviewing += p.qty; }
      else if (p.status === 'In Transit') row.inTransit += p.qty;
      byWh.set(wid, row);
    }
    const rows = [...byWh.values()].sort((a, b) => (b.onHand + b.inTransit) - (a.onHand + a.inTransit));
    return {
      rows,
      peerCount: peers.length,
      onHandTotal:    rows.reduce((s, r) => s + r.onHand, 0),
      inTransitTotal: rows.reduce((s, r) => s + r.inTransit, 0),
    };
  })();
  const currentWhId = peers.find(p => p.id === item.id)?.warehouse_id ?? null;

  const save = async () => {
    // The editor has no Confirm of its own, so Save asks what the PO drawer's
    // Confirm would. An answer lands in the form as it is given.
    let next = draft;
    if (cat === 'RAM') {
      const settled = await settlePartQuestion(
        { ...draft, category: cat, _partKept: partKept },
        l => partQ.ask(l),
        (l, patch) => {
          if ('_partKept' in patch) {
            setPartKept(patch._partKept ?? null);
            return { ...l, ...patch };
          }
          set(patch);
          return { ...l, ...cascadePatch(cat, l, patch) };
        },
      );
      if (!settled) return;
      const { category: _category, _partKept: _kept, ...answered } = settled;
      next = answered;
    }
    setSaving(true);
    setBlocked(null);
    try {
      await api.patch(`/api/inventory/${itemId}`, inventoryEditPatch(initialRef.current!, next));
      onSaved();
    } catch (err) {
      // 409 with the committed-to-open-sell-order message is structured: a
      // sell order is locking this line. Render the workflow banner with the
      // open orders called out by name. Any other failure goes to the toast.
      if (err instanceof ApiError && err.status === 409 && /committed to an open sell order/.test(err.message)) {
        const openOrders = linkedSellOrders.filter(so => so.status !== 'Done');
        const fields: string[] = [];
        if (Number(next.qty) !== item.qty) fields.push('qty');
        if (next.status !== item.status) fields.push('status');
        setBlocked({ orders: openOrders, fields });
      } else {
        showErrorDialog(err instanceof Error ? err.message : 'Save failed');
      }
    } finally {
      setSaving(false);
    }
  };

  const TABS: { id: Tab; label: string; icon: IconName; count?: number }[] = [
    { id: 'details', label: 'Details',            icon: mayWork ? 'edit' : 'info' },
    showsMoney
      ? { id: 'pricing', label: 'Pricing & quantity', icon: 'dollar' }
      : { id: 'pricing', label: t('quantity'), icon: 'package' },
    { id: 'history', label: 'Activity log',       icon: 'history', count: events.length },
  ];

  return (
    <>
      {/* Breadcrumb */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--fg-subtle)', marginBottom: 10 }}>
        <button onClick={cancel} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--fg-subtle)', cursor: 'pointer', fontSize: 'inherit', fontFamily: 'inherit' }}>{t('inventoryTitle')}</button>
        <Icon name="chevronRight" size={12} />
        <span className="mono">{lotRef}</span>
        {mayWork && (
          <>
            <Icon name="chevronRight" size={12} />
            <span style={{ color: 'var(--fg)' }}>{t('edit')}</span>
          </>
        )}
      </div>

      {/* Header */}
      <div className="page-head" style={{ alignItems: 'flex-start' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, minWidth: 0 }}>
          <div style={{
            width: 52, height: 52, borderRadius: 12,
            background: 'var(--accent-soft)', color: 'var(--accent-strong)',
            display: 'grid', placeItems: 'center', flexShrink: 0,
          }}>
            <Icon name={cat === 'RAM' ? 'chip' : (cat === 'SSD' || cat === 'HDD') ? 'drive' : 'box'} size={24} />
          </div>
          <div style={{ minWidth: 0 }}>
            <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span>{itemTitle}</span>
              {dirty && <span className="chip warn" style={{ fontSize: 10.5 }}>{t('ieUnsaved')}</span>}
            </h1>
            <div className="page-sub" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span className="mono">{lotRef}</span>
              <span style={{ color: 'var(--border-strong)' }}>·</span>
              <span className="mono" style={{ color: 'var(--fg-muted)' }}>{draft.partNumber || '—'}</span>
              <span style={{ color: 'var(--border-strong)' }}>·</span>
              <span>{t('submittedBy')} {item.user_name.split(' ')[0]} · {fmtDate(item.created_at, locale)}</span>
            </div>
            {!mayWork && <ViewOnlyNote access="inventory.view" />}
          </div>
        </div>
        <div className="page-actions">
          <PrintStockLabelButton
            variant="full"
            lot={{
              ...item, item_type: item.item_type ?? null, po_line_no: item.product_no,
              part_number: draft.partNumber || item.part_number,
            }}
            onPrinted={(name) => showSuccessToast(t('pkLabelPrinted', { id: name }))}
          />
          {mayWork ? (
            <>
              <button
                className="btn"
                disabled={archived || !sellable}
                title={sellable ? t('ebSendTip', { n: sellable }) : t('ebSendNoneTip')}
                onClick={() => setSendingToEbay(true)}
              >
                <Icon name="package" size={13} /> {t('ebSendTitle')}
              </button>
              <button className="btn" onClick={cancel}>{t('cancel')}</button>
              <button className="btn accent" disabled={!dirty || saving || archived} onClick={save}>
                <Icon name="check" size={13} /> {saving ? '…' : t('save')}
              </button>
            </>
          ) : <button className="btn" onClick={cancel}>{t('back')}</button>}
        </div>
      </div>

      {/* Tabs */}
      <div className="tabs">
        {TABS.map(tt => (
          <button
            key={tt.id}
            className={'tab ' + (tab === tt.id ? 'active' : '')}
            onClick={() => setTab(tt.id)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}
          >
            <Icon name={tt.icon} size={13} />
            {tt.label}
            {tt.count !== undefined && (
              <span style={{ fontSize: 10.5, padding: '1px 6px', borderRadius: 999, background: 'var(--bg-soft)', color: 'var(--fg-subtle)', fontWeight: 600 }}>
                {tt.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {archived && (
        <div className="card" style={{
          padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10,
          background: 'var(--bg-soft)', borderStyle: 'dashed', marginBottom: 14,
        }}>
          <div style={{
            width: 28, height: 28, borderRadius: 6,
            background: 'oklch(0.96 0.04 295)', color: 'oklch(0.45 0.16 295)',
            display: 'grid', placeItems: 'center', flexShrink: 0,
          }}>
            <Icon name="box" size={14} />
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--fg-muted)', lineHeight: 1.45 }}>
            <strong style={{ color: 'var(--fg)' }}>{t('ieArchivedTitle')}</strong> · {linkedSentence(t(mayWork ? 'ieArchivedBody' : 'ieArchivedBodyView'), item.order_id, '/purchase-orders/' + item.order_id, undefined, !seesStock || undefined)}
          </div>
        </div>
      )}

      {blocked && (
        <BlockedByOpenOrdersBanner
          orders={blocked.orders}
          fields={blocked.fields}
          lotRef={lotRef}
          onDismiss={() => setBlocked(null)}
        />
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 320px', gap: 18, alignItems: 'flex-start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          {tab === 'details' && (
            <DetailsPanel
              item={item}
              draft={draft}
              set={set}
              stock={stock}
              currentWhId={currentWhId}
              linkedSellOrders={seesSales ? linkedSellOrders : null}
              mayWork={mayWork}
            />
          )}
          {tab === 'details' && seesEbay && <LotEbayCard listings={ebayListings} />}
          {tab === 'pricing' && (
            <PricingPanel
              item={item}
              draft={draft}
              set={set}
              revenue={revenue}
              profit={profit}
              margin={margin}
              lossy={lossy}
              refMatch={refMatch}
              mayWork={mayWork}
              showsMoney={showsMoney}
            />
          )}
          {tab === 'history' && (
            <HistoryPanel events={events} />
          )}
        </div>

        {/* Right column — summary, with the lot's Actions cards above the danger zone */}
        <SummaryColumn
          item={item}
          draft={draft}
          revenue={revenue}
          profit={profit}
          margin={margin}
          mayWork={mayWork}
          showsMoney={showsMoney}
          actions={<>
            {mayManage && (
              <FoundUnitsCard item={item} onAdded={() => { setReload(n => n + 1); onSaved(); }} />
            )}
            <ActionsPanel {...recActions.panel} />
          </>}
        />
      </div>
      {recActions.overlay}

      {dirty && (
        <div className="save-bar">
          <div className="save-bar-msg">
            <span className="chip warn" style={{ fontSize: 10.5 }}>{t('ieUnsaved')}</span>
            <span>{t('ieUnsavedChangesPre')} <strong>{itemTitle || lotRef}</strong>{t('ieUnsavedChangesPost')}</span>
          </div>
          <div className="save-bar-actions">
            <button className="btn" onClick={cancel}>{t('cancel')}</button>
            <button className="btn accent" disabled={saving} onClick={save}>
              <Icon name="check" size={13} /> {saving ? '…' : t('save')}
            </button>
          </div>
        </div>
      )}
      {partQ.dialog}
      {sendingToEbay && sellable !== null && (
        <SendToEbayDialog
          inventoryId={item.id}
          lotRef={lotRef}
          sellable={sellable}
          defaultSpec={itemTitle}
          defaultPrice={item.sell_price}
          unitCost={item.unit_cost}
          onClose={() => setSendingToEbay(false)}
          onSent={(ids) => {
            setSendingToEbay(false);
            setEbayReload(n => n + 1);
            showSuccessToast(t('ebToastSent', { ids: ids.join(', ') }));
          }}
        />
      )}
    </>
  );
}

// ─── Details ─────────────────────────────────────────────────────────────────
function DetailsPanel({
  item, draft, set, stock, currentWhId, linkedSellOrders, mayWork,
}: {
  item: DetailRow;
  draft: Draft;
  set: (patch: Partial<Draft>) => void;
  stock: {
    rows: StockRow[]; peerCount: number;
    onHandTotal: number; inTransitTotal: number;
  } | null;
  currentWhId: string | null;
  /** Null for a reader without the Sell orders tab. */
  linkedSellOrders: LinkedSellOrder[] | null;
  mayWork: boolean;
}) {
  const { t, locale } = useT();
  const cat = item.category;
  return (
    <>
      <div className="card">
        <div className="card-head">
          <div>
            <div className="card-title">{t('ieSpecsTitle', { cat })}</div>
            {mayWork && (
              <div className="card-sub">
                {t('ieSpecsSub')}
              </div>
            )}
          </div>
          <span className={'chip ' + (cat === 'RAM' ? 'info' : cat === 'SSD' ? 'pos' : cat === 'HDD' ? 'cool' : 'warn')}>{cat}</span>
        </div>
        <div className="card-body">
          {mayWork ? (
            <>
              {cat === 'RAM' && (
                <div className="grid-2">
                  <Spec label={t('brand')}       ><CatSelect value={draft.brand}          options={RAM_BRANDS}      onChange={v => set({ brand: v })} /></Spec>
                  <Spec label={t('capacity')}    ><CatSelect value={draft.capacity}       options={RAM_CAP}         onChange={v => set({ capacity: v })} /></Spec>
                  <Spec label={t('generation')}  ><CatSelect value={draft.generation}     options={RAM_GENERATIONS} onChange={v => set({ generation: v })} /></Spec>
                  <Spec label={t('type')}        ><CatSelect value={draft.type}           options={RAM_DEVICE_TYPES} onChange={v => set({ type: v })} /></Spec>
                  <Spec label={t('klass')}       ><CatSelect value={draft.classification} options={allowedOptions('RAM', 'classification', draft, RAM_CLASS)} onChange={v => set({ classification: v })} /></Spec>
                  <Spec label={t('rank')}        ><CatSelect value={draft.rank}           options={allowedOptions('RAM', 'rank', draft, RAM_RANK)} onChange={v => set({ rank: v })} /></Spec>
                  <Spec label={t('chipNumber')}>
                    <input className="input mono" value={draft.chipNumber}
                      onChange={e => set({ chipNumber: e.target.value.toUpperCase() })}
                      onBlur={e => set({ chipNumber: chipMarkingCanon(e.target.value, draft.brand) })} />
                  </Spec>
                  <Spec label={t('speedMhz')}    >
                    <input className="input" value={draft.speed} onChange={e => set({ speed: e.target.value })} />
                  </Spec>
                </div>
              )}
              {cat === 'SSD' && (
                <div className="grid-2">
                  <Spec label={t('brand')}        ><CatCombo  value={draft.brand}      options={SSD_BRANDS}    onChange={v => set({ brand: v })} /></Spec>
                  <Spec label={t('capacity')}     ><CatSelect value={draft.capacity}   options={SSD_CAP}       onChange={v => set({ capacity: v })} /></Spec>
                  <Spec label={t('interfaceLbl')} ><CatSelect value={draft.interface}  options={SSD_INTERFACE} onChange={v => set({ interface: v })} /></Spec>
                  <Spec label={t('formFactor')}   ><CatSelect value={draft.formFactor} options={allowedOptions('SSD', 'formFactor', draft, SSD_FORM)} onChange={v => set({ formFactor: v })} /></Spec>
                </div>
              )}
              {cat === 'HDD' && (
                <div className="grid-2">
                  <Spec label={t('brand')}        ><CatCombo  value={draft.brand}      options={HDD_BRANDS}    onChange={v => set({ brand: v })} /></Spec>
                  <Spec label={t('capacity')}     ><CatCombo  value={draft.capacity}   options={HDD_CAP}       onChange={v => set({ capacity: v })} /></Spec>
                  <Spec label={t('interfaceLbl')} ><CatSelect value={draft.interface}  options={HDD_INTERFACE} onChange={v => set({ interface: v })} /></Spec>
                  <Spec label={t('formFactor')}   ><CatSelect value={draft.formFactor} options={HDD_FORM}      onChange={v => set({ formFactor: v })} /></Spec>
                  <Spec label={t('rpm')}          ><CatSelect value={draft.rpm}        options={HDD_RPM}       onChange={v => set({ rpm: v })} /></Spec>
                </div>
              )}
              {cat === 'Other' && (
                <Spec label={t('description')}>
                  <input className="input" value={draft.description} onChange={e => set({ description: e.target.value })} />
                </Spec>
              )}

              {cat === 'RAM' && <RamShortCode line={draft} quiet />}
              <div className="divider" />

              <div className="grid-2">
                <div className="field">
                  <label className="label">{t('partNumber')}</label>
                  <PartNumberField
                    value={draft.partNumber}
                    onChange={v => set({ partNumber: v })}
                    placeholder="—"
                  />
                </div>
                <div className="field">
                  <label className="label">{t('condition')}</label>
                  <select
                    className="select"
                    value={draft.condition}
                    onChange={e => set({ condition: e.target.value })}
                  >
                    {CONDITIONS.map(c => <option key={c}>{c}</option>)}
                  </select>
                </div>
                {(cat === 'SSD' || cat === 'HDD') && (
                  <div className="field">
                    <label className="label">{t('healthPct')}</label>
                    <input
                      type="number" min={0} max={100} step={0.1}
                      className="input"
                      value={draft.health}
                      onChange={e => set({ health: e.target.value })}
                      placeholder="—"
                    />
                  </div>
                )}
              </div>
            </>
          ) : <SpecFacts item={item} />}
        </div>
      </div>

      {stock && stock.peerCount > 1 && (
        <div className="card">
          <div className="card-head">
            <div>
              <div className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {t('ieStockAcrossWh')}
                <span className="chip muted" style={{ fontSize: 10.5 }}>
                  <span className="mono">{draft.partNumber || '—'}</span>
                </span>
              </div>
              <div className="card-sub">
                {t('ieStockAggregatedBy', { n: stock.peerCount })}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
              <StockTotal label={t('ieOnHand')}    value={stock.onHandTotal}    tone="var(--pos)"  icon="warehouse" />
              <div style={{ width: 1, alignSelf: 'stretch', background: 'var(--border)' }} />
              <StockTotal label={t('ieInTransit')} value={stock.inTransitTotal} tone="var(--info)" icon="truck" />
            </div>
          </div>
          <div style={{ padding: '6px 6px 12px' }}>
            <table className="table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th style={{ width: 32 }}></th>
                  <th>{t('warehouse')}</th>
                  <th style={{ textAlign: 'right' }}>{t('ieOnHand')}</th>
                  <th style={{ textAlign: 'right' }}>{t('ieInTransit')}</th>
                  <th style={{ textAlign: 'right', width: 90 }}>{t('ieLots')}</th>
                </tr>
              </thead>
              <tbody>
                {stock.rows.map(r => {
                  const isCurrent = r.whId === currentWhId;
                  const empty = r.onHand === 0 && r.inTransit === 0;
                  return (
                    <tr key={r.whId} style={{ opacity: empty ? 0.55 : 1 }}>
                      <td>
                        <div style={{
                          width: 26, height: 26, borderRadius: 7,
                          background: isCurrent ? 'var(--accent-soft)' : 'var(--bg-soft)',
                          color: isCurrent ? 'var(--accent-strong)' : 'var(--fg-subtle)',
                          display: 'grid', placeItems: 'center',
                          border: '1px solid ' + (isCurrent ? 'color-mix(in oklch, var(--accent) 35%, transparent)' : 'var(--border)'),
                          fontSize: 10, fontWeight: 700, letterSpacing: '0.02em',
                        }}>{r.whShort}</div>
                      </td>
                      <td>
                        <div style={{ fontSize: 13, fontWeight: 500 }}>
                          {r.whShort}
                          {isCurrent && (
                            <span className="chip" style={{
                              marginLeft: 8, fontSize: 10,
                              background: 'var(--accent-soft)', color: 'var(--accent-strong)',
                              borderColor: 'color-mix(in oklch, var(--accent) 35%, transparent)',
                            }}>{t('ieThisItem')}</span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>{r.whRegion}</div>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <span className="mono" style={{ fontWeight: r.onHand > 0 ? 600 : 400, color: r.onHand > 0 ? 'var(--fg)' : 'var(--fg-subtle)' }}>
                          {r.onHand || '—'}
                        </span>
                        {r.reviewing > 0 && (
                          <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', marginTop: 2 }}>
                            {t('ieReviewingN', { n: r.reviewing })}
                          </div>
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {r.inTransit > 0 ? (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Icon name="truck" size={11} style={{ color: 'var(--info)' }} />
                            <span className="mono" style={{ fontWeight: 600, color: 'var(--info)' }}>{r.inTransit}</span>
                          </span>
                        ) : <span className="mono" style={{ color: 'var(--fg-subtle)' }}>—</span>}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <span className="mono" style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{r.lines || '—'}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div style={{
              padding: '10px 16px 4px', display: 'flex',
              justifyContent: 'space-between', alignItems: 'center', gap: 10,
              borderTop: '1px solid var(--border)', marginTop: 6,
            }}>
              <div style={{ fontSize: 11.5, color: 'var(--fg-subtle)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon name="info" size={11} />
                {t('ieCountsInclude')}
              </div>
              {mayWork && (
                <button className="btn sm" disabled title={t('ieRequestTransferTooltip')}>
                  <Icon name="arrow" size={12} /> {t('ieRequestTransfer')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {linkedSellOrders && (
        <div className="card">
          <div className="card-head">
            <div>
              <div className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {t('ieLinkedSellOrders')}
                <span className="chip muted" style={{ fontSize: 10.5 }}>{linkedSellOrders.length}</span>
              </div>
              <div className="card-sub">{t('ieLinkedSellOrdersSub')}</div>
            </div>
          </div>
          {linkedSellOrders.length === 0 ? (
            <div className="card-body" style={{ padding: 24, textAlign: 'center', color: 'var(--fg-subtle)', fontSize: 13 }}>
              {t('ieNoSellOrdersRef')}
            </div>
          ) : (
            <div style={{ padding: '4px 6px 10px' }}>
              <table className="table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th>{t('sellOrders')}</th>
                    <th>{t('fieldCustomer')}</th>
                    <th>{t('status')}</th>
                    <th style={{ textAlign: 'right' }}>{t('qty')}</th>
                    <th style={{ textAlign: 'right' }}>{t('fieldUnitPrice')}</th>
                    <th style={{ textAlign: 'right' }}>{t('date')}</th>
                  </tr>
                </thead>
                <tbody>
                  {linkedSellOrders.map(so => (
                    <tr key={so.id}>
                      <td><RouteLink to={'/sell-orders/' + so.id} className="mono rec-link" style={{ fontSize: 12.5 }}>{so.id}</RouteLink></td>
                      <td style={{ fontSize: 13 }}>{so.customer_name ?? '—'}</td>
                      <td>
                        <span className={'chip ' + soTone(so.status)} style={{ fontSize: 10.5 }}>{sellStatusLabel(so.status, t, true)}</span>
                      </td>
                      <td className="mono" style={{ textAlign: 'right' }}>{so.qty}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{fmtUSD(so.unit_price, locale)}</td>
                      <td style={{ textAlign: 'right', fontSize: 12, color: 'var(--fg-muted)' }}>
                        {relTime(so.created_at, locale)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// Every eBay listing made from this lot, ended ones included: where its units went.
function LotEbayCard({ listings }: { listings: LotEbayListing[] }) {
  const { t, locale } = useT();
  const tone: Record<LotEbayListing['status'], string> = { Queued: 'warn', Listed: 'info', Sold: 'pos', Ended: 'muted' };
  const label: Record<LotEbayListing['status'], string> = {
    Queued: 'ebTabPost', Listed: 'ebTabLive', Sold: 'ebTabSold', Ended: 'ebTabEnded',
  };
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {t('ebLotCardTitle')}
            <span className="chip muted" style={{ fontSize: 10.5 }}>{listings.length}</span>
          </div>
          <div className="card-sub">{t('ebLotCardSub')}</div>
        </div>
      </div>
      {listings.length === 0 ? (
        <div className="card-body" style={{ padding: 24, textAlign: 'center', color: 'var(--fg-subtle)', fontSize: 13 }}>
          {t('ebNotOnEbay')}
        </div>
      ) : (
        <div style={{ padding: '4px 6px 10px' }}>
          <table className="table" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>{t('ebColListing')}</th>
                <th>{t('ebRowSpec')}</th>
                <th>{t('status')}</th>
                <th style={{ textAlign: 'right' }}>{t('ebColLeft')}</th>
                <th style={{ textAlign: 'right' }}>{t('ebRowPrice')}</th>
                <th>{t('ebColEbayItem')}</th>
              </tr>
            </thead>
            <tbody>
              {listings.map(l => (
                <tr key={l.id}>
                  <td><RouteLink to={ebayListingPath(l.id)} className="mono rec-link" style={{ fontSize: 12.5 }}>{l.id}</RouteLink></td>
                  <td style={{ fontSize: 13 }}>{l.spec ?? l.title ?? '—'}</td>
                  <td><span className={'chip ' + tone[l.status]} style={{ fontSize: 10.5 }}>{t(label[l.status])}</span></td>
                  <td className="mono" style={{ textAlign: 'right' }}>{t('ebLeftOf', { n: l.remaining, total: l.qty })}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{fmtUSD(l.listPrice, locale)}</td>
                  <td>
                    {l.ebayUrl && l.ebayItemId
                      ? <a className="mono" href={l.ebayUrl} target="_blank" rel="noreferrer">{l.ebayItemId}</a>
                      : <span style={{ color: 'var(--fg-subtle)' }}>—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function StockTotal({ label, value, tone, icon }: {
  label: string;
  value: number;
  tone: string;
  icon: IconName;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <Icon name={icon} size={13} style={{ color: tone }} />
      <div>
        <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>{label}</div>
        <div className="mono" style={{ fontSize: 16, fontWeight: 600, color: tone, marginTop: 1 }}>{value}</div>
      </div>
    </div>
  );
}

function Spec({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <label className="label">{label}</label>
      {children}
    </div>
  );
}

// Genuinely read-only value (warehouse, order id — neither has a write path).
// Deliberately NOT dressed as an `.input`: a box that looks like a text field
// but ignores every click reads as a broken form, which is exactly what sent
// the spec fields above down that road.
function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="field">
      <label className="label">{label}</label>
      <div
        style={{
          padding: '7px 0', fontSize: 13,
          color: value ? 'var(--fg)' : 'var(--fg-subtle)',
          userSelect: 'text',
        }}
      >
        {value ?? '—'}
      </div>
    </div>
  );
}

// The Specs card as facts, for a reader who can't correct them.
function SpecFacts({ item }: { item: DetailRow }) {
  const { t } = useT();
  const cat = item.category;
  const rows: [string, string | number | null][] =
    cat === 'RAM' ? [
      [t('brand'), item.brand], [t('capacity'), item.capacity], [t('generation'), item.generation], [t('type'), item.type],
      [t('klass'), item.classification], [t('rank'), item.rank], [t('chipNumber'), item.chip_number], [t('speedMhz'), item.speed],
    ]
    : cat === 'Other' ? [[t('description'), item.description]]
    : [
      [t('brand'), item.brand], [t('capacity'), item.capacity], [t('interfaceLbl'), item.interface], [t('formFactor'), item.form_factor],
      ...(cat === 'HDD' ? [[t('rpm'), item.rpm] as [string, number | null]] : []),
    ];
  return (
    <>
      <div className="grid-2">{rows.map(([label, value]) => <Row key={label} label={label} value={value || null} />)}</div>
      {cat === 'RAM' && <RamShortCode line={item} quiet />}
      <div className="divider" />
      <div className="grid-2">
        <Row label={t('partNumber')} value={item.part_number || null} />
        <Row label={t('condition')} value={item.condition} />
        {(cat === 'SSD' || cat === 'HDD') && <Row label={t('healthPct')} value={item.health} />}
      </div>
    </>
  );
}

// ─── Pricing & Quantity ──────────────────────────────────────────────────────
function PricingPanel({
  item, draft, set, revenue, profit, margin, lossy, refMatch, mayWork, showsMoney,
}: {
  item: DetailRow;
  draft: Draft;
  set: (patch: Partial<Draft>) => void;
  revenue: number;
  profit: number;
  margin: number;
  lossy: boolean;
  refMatch: RefMatch | null;
  mayWork: boolean;
  showsMoney: boolean;
}) {
  const { t, locale } = useT();
  const ownPo = !useCan()('inventory.view') || undefined;
  // The route refuses qty and unit cost from Ready to Pay on (closed book);
  // every other field still saves. `=== true`: a backend without the flag
  // leaves the inputs open and the route stays the gate.
  const goodsLocked = item.order_closed_book === true || item.line_held === true;
  // A bare disabled .input renders like an open one; this is .order-readonly's look.
  const lockedStyle = goodsLocked ? { opacity: 0.7, background: 'var(--bg-soft)' } : undefined;
  return (
    <>
      <div className="card">
        <div className="card-head">
          <div>
            <div className="card-title">{t(showsMoney ? 'iePricingQty' : 'quantity')}</div>
            {mayWork && (
              <div className="card-sub">
                {item.line_held === true
                  ? t('ieGoodsHeldHint')
                  : goodsLocked
                  ? linkedSentence(t('ieGoodsLockedHint'), item.order_id, '/purchase-orders/' + item.order_id, undefined, ownPo)
                  : t('iePricingQtySub')}
              </div>
            )}
          </div>
          <span className={'chip dot ' + statusTone(draft.status)}>{draft.status}</span>
        </div>
        <div className="card-body">
          {mayWork ? (
            <div className="grid-2">
              <div className="field">
                <label className="label">{t('quantity')}</label>
                <input
                  className="input mono"
                  type="number"
                  min={0}
                  value={draft.qty}
                  disabled={goodsLocked}
                  style={lockedStyle}
                  onChange={e => set({ qty: e.target.value })}
                />
              </div>
              <div className="field">
                <label className="label">{t('status')}</label>
                <select className="select" value={draft.status} onChange={e => set({ status: e.target.value })}>
                  {LINE_STATUSES.map(s => <option key={s}>{s}</option>)}
                  {draft.status === 'Archived' && <option>Archived</option>}
                </select>
              </div>
              <div className="field">
                <label className="label">{t('unitCost')}</label>
                <input
                  className="input mono"
                  type="number"
                  step="0.01"
                  min={0}
                  value={draft.unitCost}
                  disabled={goodsLocked}
                  style={lockedStyle}
                  onChange={e => set({ unitCost: e.target.value })}
                />
              </div>
              <div className="field">
                <label className="label">{t('sellPrice')} <span style={{ color: 'var(--fg-subtle)', fontWeight: 400 }}>({t('unit')})</span></label>
                <input
                  className="input mono"
                  type="number"
                  step="0.01"
                  min={0}
                  value={draft.sellPrice}
                  onChange={e => set({ sellPrice: e.target.value })}
                  placeholder="—"
                />
              </div>
            </div>
          ) : (
            <div className="grid-2">
              <Row label={t('quantity')} value={item.qty} />
              <Row label={t('status')} value={item.status} />
              {showsMoney && <>
                <Row label={t('unitCost')} value={fmtUSD(item.unit_cost, locale)} />
                <Row label={t('sellPrice')} value={item.sell_price == null ? null : fmtUSD(item.sell_price, locale)} />
              </>}
            </div>
          )}

          {lossy && (
            <div style={{
              marginTop: 14, padding: '10px 12px', borderRadius: 8,
              background: 'var(--warn-soft)', color: 'oklch(0.45 0.13 75)',
              fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 8,
              border: '1px solid color-mix(in oklch, var(--warn) 30%, transparent)',
            }}>
              <Icon name="alert" size={13} />
              {t('ieLossyBanner')}
            </div>
          )}

          {showsMoney && <>
            <div className="divider" />

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14 }}>
              <Stat label={t('revenue')} value={fmtUSD(revenue, locale)} />
              <Stat label={t('profit')}  value={fmtUSD(profit, locale)}  tone={profit >= 0 ? 'pos' : 'neg'} />
              <Stat label={t('margin')}  value={margin.toFixed(1) + '%'} tone={margin >= 25 ? 'pos' : margin >= 10 ? 'muted' : 'neg'} />
            </div>
          </>}
        </div>
      </div>

      {refMatch && (
        <div className="card">
          <div className="card-head">
            <div>
              <div className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {t('ieMarketReference')}
                {refMatch.source && (
                  <span className="chip muted" style={{ fontSize: 10.5 }}>{refMatch.source}</span>
                )}
              </div>
              <div className="card-sub">{t('ieMarketRefSub', { label: refMatch.label })}</div>
            </div>
            <span className="chip" style={{ fontSize: 11 }}>
              <Icon name={refMatch.demand === 'high' ? 'trending' : refMatch.demand === 'low' ? 'trendDown' : 'minus'} size={11} />
              {' '}{refMatch.demand === 'high' ? t('ieDemandHigh') : refMatch.demand === 'low' ? t('ieDemandLow') : t('ieDemandSteady')}
            </span>
          </div>
          <div className="card-body" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14 }}>
            <div>
              <div style={{ fontSize: 11, color: 'var(--fg-subtle)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{t('ieTargetCost')}</div>
              <div className="mono" style={{ fontSize: 18, fontWeight: 600, marginTop: 4 }}>{fmtUSD(refMatch.target, locale)}</div>
              <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>
                {t('ieRangeIs', { low: fmtUSD0(refMatch.low, locale), high: fmtUSD0(refMatch.high, locale) })}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: 'var(--fg-subtle)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{t('ieAvgSell')}</div>
              <div className="mono" style={{ fontSize: 18, fontWeight: 600, marginTop: 4, color: 'var(--pos)' }}>{fmtUSD(refMatch.avgSell, locale)}</div>
              <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>{t('ieSampleLines', { n: refMatch.samples })}</div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: 'var(--fg-subtle)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{t('ieSuggestedPrice')}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                <span className="mono" style={{ fontSize: 18, fontWeight: 600 }}>{fmtUSD(refMatch.avgSell, locale)}</span>
                {mayWork && refMatch.avgSell != null && (
                  <button
                    className="btn sm"
                    onClick={() => set({ sellPrice: refMatch.avgSell!.toFixed(2) })}
                    title={t('ieApplySuggested')}
                  >{t('apply')}</button>
                )}
              </div>
              <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>
                {t('ieUpdatedOn', { date: fmtDate(refMatch.updatedAt, locale) })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Warehouse / origin (read-only — backend doesn't expose move-warehouse yet) */}
      <div className="card">
        <div className="card-head">
          <div className="card-title">{t('ieLocation')}</div>
        </div>
        <div className="card-body">
          <div className="grid-2">
            <Row label={t('warehouse')} value={item.warehouse_short ? `${item.warehouse_short} · ${item.warehouse_region ?? ''}` : null} />
            <Row label={t('ieOrder')}     value={<PoLink id={item.order_id} />} />
          </div>
        </div>
      </div>
    </>
  );
}

// A lot outside the reader's view of the stock is their own, and so is its order.
function PoLink({ id }: { id: string }) {
  const own = !useCan()('inventory.view');
  return <RecordLink to={'/purchase-orders/' + id} className="mono rec-link" opens={own || undefined}>{id}</RecordLink>;
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'pos' | 'neg' | 'muted' }) {
  const color = tone === 'pos' ? 'var(--pos)' : tone === 'neg' ? 'var(--neg)' : tone === 'muted' ? 'var(--fg-subtle)' : 'var(--fg)';
  return (
    <div style={{
      padding: 12, borderRadius: 10,
      background: 'var(--bg-soft)', border: '1px solid var(--border)',
    }}>
      <div style={{ fontSize: 11, color: 'var(--fg-subtle)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>{label}</div>
      <div className="mono" style={{ fontSize: 20, fontWeight: 600, marginTop: 4, color }}>{value}</div>
    </div>
  );
}

// ─── Activity log ────────────────────────────────────────────────────────────
function HistoryPanel({ events }: { events: Event[] }) {
  const { t, locale } = useT();
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title">{t('ieActivityLog')}</div>
          <div className="card-sub">{t('ieActivityLogSub')}</div>
        </div>
        <span className="chip muted">{t('ieEventCount', { n: events.length })}</span>
      </div>
      <div className="card-body" style={{ padding: 0 }}>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {events.length === 0 && (
            <div style={{ padding: 18, color: 'var(--fg-subtle)', fontSize: 12 }}>{t('ieNoHistoryYet')}</div>
          )}
          {events.map((e, i) => (
            <div key={e.id} style={{ display: 'flex', gap: 12, padding: '12px 18px', borderBottom: i < events.length - 1 ? '1px solid var(--border)' : 'none' }}>
              <div style={{ width: 28, height: 28, borderRadius: 8, background: 'var(--bg-soft)', color: 'var(--fg-muted)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                <Icon name={KIND_ICON[e.kind] ?? 'info'} size={13} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 500 }}>
                  {summarizeEvent(e, t, locale)}
                </div>
                <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>
                  {e.actor_name ?? 'system'} · {relTime(e.created_at, locale)}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function summarizeEvent(e: Event, t: Translate, locale = 'en-US'): string {
  const d = e.detail as Record<string, unknown>;
  if (e.kind === 'created') return 'Item created';
  if (e.kind === 'status')  return `Status → ${String(d.to ?? '?')}`;
  if (e.kind === 'priced')  return `Sell price → ${fmtUSD0(Number(d.to ?? 0), locale)}`;
  if (e.kind === 'edited')  return `${String(d.field ?? 'field')}: ${String(d.from ?? '?')} → ${String(d.to ?? '?')}`;
  if (e.kind === 'found') {
    return [t('ieFoundEvent', { n: String(d.qty ?? '?') }), d.note ? `"${String(d.note)}"` : null, d.sellOrder ? String(d.sellOrder) : null]
      .filter(Boolean).join(' · ');
  }
  return e.kind;
}

// Units on the shelf the lot didn't count. They go into a $0 lot of the same
// product, so the PO's paid total and the purchaser's commission don't move.
function FoundUnitsCard({ item, onAdded }: { item: DetailRow; onAdded: () => void }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  // Text, so the field can sit empty while a number is retyped.
  const [qtyText, setQtyText] = useState('1');
  const qty = foundQty(qtyText);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (qty === null) return;
    setBusy(true);
    try {
      await api.post(`/api/inventory/${item.id}/found`, { qty, note: note.trim() });
      showSuccessToast(t('ieFoundAdded', { n: qty }));
      setOpen(false); setQtyText('1'); setNote('');
      onAdded();
    } catch (e) {
      handleFetchError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title">{t('ieFoundTitle')}</div>
          <div className="card-sub">
            {item.found_of ? t('ieFoundIsFound', { note: item.found_note ?? '—' }) : t('ieFoundSub')}
          </div>
        </div>
      </div>
      <div className="card-body">
        <button className="btn" onClick={() => setOpen(true)}>
          <Icon name="plus" size={13} /> {t('ieFoundButton')}
        </button>
      </div>
      {open && (
        <Modal onClose={() => { if (!busy) setOpen(false); }} shellStyle={{ maxWidth: 420, width: 'calc(100vw - 80px)' }}>
          <div className="modal-head">
            <div className="modal-title">{t('ieFoundTitle')}</div>
          </div>
          <div className="modal-body found-form">
            <p className="found-form-lead">{t('ieFoundSub')}</p>
            <label className="found-field">
              {t('sodFoundQty')}
              <input className="input found-qty" type="number" min={1} step={1} value={qtyText}
                onChange={e => setQtyText(e.target.value)} />
            </label>
            <label className="found-field">
              {t('sodFoundNote')}
              <textarea className="input" autoFocus rows={2} maxLength={200} value={note}
                placeholder={t('sodFoundNotePlaceholder')} onChange={e => setNote(e.target.value)} />
            </label>
          </div>
          <div className="modal-foot">
            <button className="btn" disabled={busy} onClick={() => setOpen(false)}>{t('cancel')}</button>
            <button className="btn primary" disabled={busy || qty === null || !note.trim()} onClick={() => { void submit(); }}>
              {t('sodFoundConfirm', { n: qty ?? 0 })}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ─── Right summary column ────────────────────────────────────────────────────
function SummaryColumn({
  item, draft, revenue, profit, margin, mayWork, showsMoney, actions,
}: {
  item: DetailRow;
  draft: Draft;
  revenue: number;
  profit: number;
  margin: number;
  mayWork: boolean;
  showsMoney: boolean;
  actions: ReactNode;
}) {
  const { t, locale } = useT();
  const sellable = draft.status === 'Reviewing' || draft.status === 'Done';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, position: 'sticky', top: 16 }}>
      <div className="card">
        <div className="card-head">
          <div className="card-title">{t('ieAtAGlance')}</div>
        </div>
        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SummaryRow label={t('status')} value={<span className={'chip dot ' + statusTone(draft.status)}>{draft.status}</span>} />
          <SummaryRow label={t('quantity')} value={<span className="mono">{draft.qty}</span>} />
          {showsMoney && <>
            <SummaryRow label={t('unitCost')} value={<span className="mono">{fmtUSD(Number(draft.unitCost) || 0, locale)}</span>} />
            <SummaryRow label={t('sellPrice')} value={
              <span className="mono">{draft.sellPrice ? fmtUSD(Number(draft.sellPrice), locale) : '—'}</span>
            } />
            <div className="divider" style={{ margin: '4px 0' }} />
            <SummaryRow label={t('revenue')} value={<span className="mono">{fmtUSD(revenue, locale)}</span>} />
            <SummaryRow label={t('profit')} value={<span className={'mono ' + (profit >= 0 ? 'pos' : 'neg')} style={{ fontWeight: 600 }}>{fmtUSD(profit, locale)}</span>} />
            <SummaryRow label={t('margin')} value={<span className="mono">{margin.toFixed(1)}%</span>} />
          </>}
        </div>
      </div>


      <div className="card">
        <div className="card-head">
          <div className="card-title">{t('submittedBy')}</div>
        </div>
        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SummaryRow label={t('ieOrder')} value={<PoLink id={item.order_id} />} />
          <SummaryRow label={t('warehouse')} value={item.warehouse_short ?? '—'} />
          <SummaryRow label={t('submitter')} value={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span className="avatar sm">{item.user_initials}</span>
              {item.user_name.split(' ')[0]}
            </span>
          } />
          <SummaryRow label={t('ieSubmittedDate')} value={fmtDate(item.created_at, locale)} />
        </div>
      </div>

      {actions}

      {mayWork && (
        <div className="card danger-card">
          <div className="card-head">
            <div className="card-title" style={{ color: 'var(--neg)' }}>{t('ieDangerZone')}</div>
          </div>
          <div className="card-body">
            <div className="danger-row">
              <div>
                <div style={{ fontWeight: 500, fontSize: 13 }}>{t('ieArchiveItem')}</div>
                <div style={{ fontSize: 11.5, color: 'var(--fg-subtle)' }}>
                  {t('ieArchiveItemSub')}
                </div>
              </div>
              <button
                className="btn danger"
                onClick={() => showErrorDialog(t('ieArchiveNotImpl'))}
              >
                {t('archive')}
              </button>
            </div>
          </div>
        </div>
      )}

      {mayWork && sellable && (
        <div className="so-tip">
          <Icon name="info" size={13} />
          <div>
            {t('ieSellableTipPre')}<strong>{draft.status === 'Reviewing' ? t('ieReadyToSell') : t('ieClosed')}</strong>{t('ieSellableTipPost')}
          </div>
        </div>
      )}
    </div>
  );
}

function SummaryRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12.5 }}>
      <span style={{ color: 'var(--fg-subtle)' }}>{label}</span>
      <span>{value}</span>
    </div>
  );
}

// Surfaced when PATCH /inventory/:id returns 409 — qty/status can't change
// while a non-Done sell order references the line. The diagram names the
// blocking orders so the user can act on them directly.
function BlockedByOpenOrdersBanner({
  orders, fields, lotRef, onDismiss,
}: {
  orders: LinkedSellOrder[];
  fields: string[];
  lotRef: string;
  onDismiss: () => void;
}) {
  const { t } = useT();
  const ALL_FIELDS = ['qty', 'status', 'price', 'cost', 'condition', 'part number', 'specs', 'health', 'rpm'];
  const lockedSet = new Set(fields.length ? fields : ['qty', 'status']);
  const allowed = ALL_FIELDS.filter(f => f !== 'qty' && f !== 'status').join(' · ');

  return (
    <div
      role="alert"
      style={{
        margin: '0 0 14px',
        border: '1px solid color-mix(in oklch, var(--neg) 35%, var(--border))',
        background: 'var(--neg-soft)',
        borderRadius: 12,
        padding: 16,
        display: 'grid',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <span style={{
          width: 28, height: 28, borderRadius: 8,
          background: 'var(--neg)', color: '#fff',
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
        }}>
          <Icon name="alert" size={15} />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600, color: 'var(--neg)', fontSize: 14 }}>
            {t('ieBlockedTitle')}
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--fg-subtle)', marginTop: 2 }}>
            {t('ieBlockedBody')}
          </div>
        </div>
        <button
          className="btn icon sm"
          onClick={onDismiss}
          title={t('dismiss')}
          style={{ flexShrink: 0 }}
        >
          <Icon name="x" size={12} />
        </button>
      </div>

      {/* Workflow diagram */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 14,
        padding: '12px 14px', borderRadius: 10,
        background: 'var(--bg)', border: '1px solid var(--border)',
        flexWrap: 'wrap',
      }}>
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '8px 12px', borderRadius: 8,
          border: '1px solid var(--border-strong)', background: 'var(--bg-soft)',
        }}>
          <Icon name="box" size={14} style={{ color: 'var(--fg-subtle)' }} />
          <div>
            <div style={{ fontSize: 12, fontWeight: 600 }}>{t('ieInventoryLineLabel')}</div>
            <div className="mono" style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>{lotRef}</div>
          </div>
        </div>

        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center',
          color: 'var(--neg)', fontSize: 10.5, fontWeight: 600,
          textTransform: 'uppercase', letterSpacing: 0.4,
        }}>
          <span>{t('ieCommittedTo')}</span>
          <Icon name="arrow" size={16} />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, flex: 1 }}>
          {orders.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--fg-subtle)', fontStyle: 'italic' }}>
              {t('ieBlockedRefreshHint')}
            </div>
          ) : (
            orders.map(so => (
              <div
                key={so.id}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8,
                  padding: '6px 10px', borderRadius: 8,
                  border: '1px solid var(--border-strong)', background: 'var(--bg-soft)',
                }}
              >
                <Icon name="invoice" size={13} style={{ color: 'var(--fg-subtle)' }} />
                <RouteLink to={'/sell-orders/' + so.id} className="mono rec-link" style={{ fontSize: 12 }}>{so.id.slice(0, 8)}</RouteLink>
                <span className={'chip ' + soTone(so.status)} style={{ fontSize: 10.5 }}>
                  {so.status}
                </span>
                {so.customer_name && (
                  <span style={{
                    fontSize: 11.5, color: 'var(--fg-subtle)',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0,
                  }}>
                    {so.customer_name}
                  </span>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Fields detail + resolution */}
      <div style={{ display: 'grid', gap: 6, fontSize: 12.5 }}>
        <div>
          <span style={{ color: 'var(--fg-subtle)' }}>{t('ieLockedFieldsLabel')} </span>
          {[...lockedSet].map((f, i) => (
            <span key={f} style={{ fontWeight: 600, color: 'var(--neg)' }}>
              {i > 0 ? ' · ' : ''}{f}
            </span>
          ))}
          <span style={{ color: 'var(--fg-subtle)' }}>   ·   {t('ieAllowedFieldsLabel', { fields: allowed })}</span>
        </div>
        <div style={{ color: 'var(--fg-subtle)' }}>
          <strong style={{ color: 'var(--fg)' }}>{t('ieResolutionLabel')}</strong> {t('ieResolutionBody')}
        </div>
      </div>
    </div>
  );
}
