// Takes units of one product off a sell order: back to stock, or to another
// order. The POs they come from are chosen by age and shown, never asked for.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '../../components/Icon';
import { Modal } from '../../components/Modal';
import { OpenSellOrderList } from '../../components/OpenSellOrderList';
import type { Currency } from '../../components/CurrencyPicker';
import { api, ApiError } from '../../lib/api';
import { showErrorDialog } from '../../lib/errorToast';
import { fmtMoney } from '../../lib/format';
import { useT } from '../../lib/i18n';
import type { SellOrderPick } from '../../lib/openSellOrders';
import { takeUnits, type Taken } from '../../lib/takeUnits';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { CustomerPicker, type Customer } from './DesktopSellOrderDraft';
import { useFixedPopover } from './popoverPlacement';

export type TakeMode = 'move' | 'remove';

export type TakeLine = {
  _cid: string;
  id: string | null;
  qty: number;
  unitPrice: number;
  sourceOrderId: string | null;
  sourceLineNo: number | null;
  found?: unknown;
  condition: string | null;
};

export function SellOrderRowMenu({ onTake, moveBlocked }: {
  onTake: (mode: TakeMode) => void;
  // Why Move is off, when it is.
  moveBlocked: string | null;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="btn icon-only sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('sodRowActions')}
        title={t('sodRowActions')}
        onClick={() => setOpen(o => !o)}
      >
        <Icon name="more" size={16} />
      </button>
      {open && (
        <RowMenuPanel
          anchor={trigger}
          moveBlocked={moveBlocked}
          onClose={() => setOpen(false)}
          onTake={mode => { setOpen(false); trigger.current?.focus(); onTake(mode); }}
        />
      )}
    </>
  );
}

function RowMenuPanel({ anchor, moveBlocked, onTake, onClose }: {
  anchor: React.RefObject<HTMLButtonElement | null>;
  moveBlocked: string | null;
  onTake: (mode: TakeMode) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const panel = useRef<HTMLDivElement>(null);
  const pos = useFixedPopover(anchor, panel, { align: 'right', gap: 6 }, onClose);
  const placed = pos !== null;
  useEscapeKey(() => { onClose(); anchor.current?.focus(); });
  // Once placed: a hidden element can't take focus.
  useEffect(() => {
    if (placed) panel.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [placed]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab') { onClose(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...panel.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return (
    <div
      ref={panel}
      className="popmenu so-row-menu"
      role="menu"
      onKeyDown={onKeyDown}
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos && !pos.hidden ? 'visible' : 'hidden' }}
    >
      <button type="button" role="menuitem" className="popmenu-item" disabled={moveBlocked !== null} onClick={() => onTake('move')}>
        <span className="ico"><Icon name="arrow" size={15} /></span>
        <span className="txt"><b>{t('sodMoveMenu')}</b>{moveBlocked && <small>{moveBlocked}</small>}</span>
      </button>
      <button type="button" role="menuitem" className="popmenu-item" onClick={() => onTake('remove')}>
        <span className="ico"><Icon name="x" size={15} /></span>
        <span className="txt"><b>{t('sodRemoveMenu')}</b></span>
      </button>
    </div>
  );
}

// One segment per lot, oldest on the left and as wide as its qty, filled by
// what is being taken.
function LotStrip({ taken, mode }: { taken: readonly Taken<TakeLine>[]; mode: TakeMode }) {
  return (
    <div className={'so-take-strip ' + mode} aria-hidden>
      {taken.filter(x => x.line.qty > 0).map(x => (
        <span key={x.line._cid} style={{ flexGrow: x.line.qty }}>
          <i style={{ transform: `scaleX(${x.take / x.line.qty})` }} />
        </span>
      ))}
    </div>
  );
}

export function SellOrderTakeDialog({
  mode, name, lines, wholeOrder, packedIds, orderId, linesVersion, amendReason, currency, customerId, customers,
  onCustomerCreated, locale, onClose, onRemove, onMoved,
}: {
  mode: TakeMode;
  name: string;
  lines: readonly TakeLine[];
  // These are all the order holds, so it can't give up every unit.
  wholeOrder: boolean;
  packedIds: ReadonlySet<string>;
  orderId: string;
  linesVersion: string | undefined;
  // The reason an amendment of a Shipped or Awaiting payment order gave; null otherwise.
  amendReason?: string | null;
  currency: Currency;
  customerId: string;
  customers: Customer[];
  onCustomerCreated: (c: Customer) => void;
  locale: string;
  onClose: () => void;
  // Units to take off each line, by its client id; a line left out is untouched.
  onRemove: (take: ReadonlyMap<string, number>) => void;
  onMoved: (orderId: string, units: number) => void;
}) {
  const { t } = useT();
  const total = lines.reduce((a, l) => a + l.qty, 0);
  const [qtyText, setQtyText] = useState(String(total));
  const [dest, setDest] = useState<'existing' | 'new'>('existing');
  const [picked, setPicked] = useState<SellOrderPick | null>(null);
  const [newCustomer, setNewCustomer] = useState(customerId);
  const [priceText, setPriceText] = useState('');
  const [busy, setBusy] = useState(false);

  const parsed = Number(qtyText);
  const qtyOk = qtyText.trim() !== '' && Number.isInteger(parsed) && parsed >= 1 && parsed <= total;
  const n = qtyOk ? parsed : 0;
  const all = n === total;
  const taken = takeUnits(lines, n, mode === 'move' ? 'oldest' : 'newest');
  const used = taken.filter(x => x.take > 0);
  const untouched = taken.filter(x => x.take === 0 && x.line.qty > 0).length;
  // Lots are chosen by PO age, so a row mixing conditions has to say which go.
  const mixedCondition = new Set(lines.map(l => l.condition)).size > 1;
  const losesTick = used.some(x => x.line.id !== null && packedIds.has(x.line.id));
  const price = priceText.trim() === '' ? null : Number(priceText);
  const priceOk = price === null || (Number.isFinite(price) && price >= 0);

  const blocked = !qtyOk ? t('sodTakeQtyRange', { n: total })
    : all && wholeOrder ? t(mode === 'move' ? 'sodMoveLeavesNone' : 'sodRemoveLeavesNone')
    : mode === 'move' && dest === 'existing' && !picked ? t('sodMovePickOrder')
    : !priceOk ? t('sodMovePriceBad')
    : null;

  // A line held at 0 goes with the rest when the whole product does.
  const going = all ? taken.filter(x => x.take > 0 || x.line.qty === 0) : used;

  const submit = async () => {
    if (blocked || busy) return;
    if (mode === 'remove') {
      onRemove(new Map(going.map(x => [x.line._cid, x.take])));
      return;
    }
    setBusy(true);
    try {
      const r = await api.post<{ orderId: string; units: number }>(`/api/sell-orders/${orderId}/move-lines`, {
        lines: going.map(x => ({ id: x.line.id, qty: x.take })),
        linesVersion,
        to: dest === 'existing' ? { orderId: picked!.id } : { customerId: newCustomer },
        ...(amendReason ? { amendReason } : {}),
        ...(price === null ? {} : { unitPrice: price }),
      });
      onMoved(r.orderId, r.units);
    } catch (e) {
      setBusy(false);
      const code = e instanceof ApiError ? (e.body as { code?: unknown } | null)?.code : undefined;
      showErrorDialog(code === 'lines_changed' ? t('sodLinesChangedReload')
        : code === 'amend_required' ? t('soAmendRequired')
        : e instanceof Error ? e.message : t('saveFailed'));
    }
  };

  const customerName = customers.find(c => c.id === newCustomer)?.name;
  const footNote = mode === 'remove' ? t('sodRemoveOnSave')
    : dest === 'existing' ? t('sodMoveNowTo', { id: picked?.id ?? '' })
    : t('sodMoveNowNew', { name: customerName ?? '' });

  const action = t(mode === 'move'
    ? (n === 1 ? 'sodMoveGoOne' : 'sodMoveGo')
    : (n === 1 ? 'sodRemoveGoOne' : 'sodRemoveGo'), { n: n || '' });

  return (
    <Modal onClose={() => { if (!busy) onClose(); }} shellClassName="so-take" ariaLabel={t(mode === 'move' ? 'sodMoveTitle' : 'sodRemoveTitle', { name })}>
      <div className="modal-head">
        <div>
          <div className="modal-title">{t(mode === 'move' ? 'sodMoveTitle' : 'sodRemoveTitle', { name })}</div>
          <div className="modal-sub">{t(mode === 'move' ? 'sodMoveSub' : 'sodRemoveSub')}</div>
        </div>
      </div>
      <form
        id="so-take-form"
        className="modal-body"
        onSubmit={e => { e.preventDefault(); void submit(); }}
      >
        <div className="so-take-qty">
          <label htmlFor="so-take-units">{t('sodTakeUnits')}</label>
          <input
            id="so-take-units"
            className="input mono"
            type="number"
            min={1}
            max={total}
            step={1}
            autoFocus
            value={qtyText}
            aria-invalid={!qtyOk}
            onFocus={e => e.currentTarget.select()}
            onChange={e => setQtyText(e.target.value)}
          />
          <span className="so-take-of">{t('sodTakeOf', { n: total })}</span>
          {!all && (
            <button type="button" className="btn sm" onClick={() => setQtyText(String(total))}>{t('sodTakeAll')}</button>
          )}
        </div>

        {lines.length > 1 && (
          <div className="so-take-lots">
            <LotStrip taken={taken} mode={mode} />
            {used.length > 0 && (
              <ul>
                {used.map(x => (
                  <li key={x.line._cid}>
                    <span>
                      <span className="mono">
                        {x.line.sourceOrderId ?? t('sodNoPo')}
                        {x.line.sourceOrderId && x.line.sourceLineNo != null && ` #${x.line.sourceLineNo}`}
                      </span>
                      {mixedCondition && <span className="so-take-cond">{x.line.condition ?? '—'}</span>}
                    </span>
                    <span className="mono">{t('sodTakeLotQty', { n: x.take, total: x.line.qty })}</span>
                    <span className="mono">{fmtMoney(x.line.unitPrice, currency, locale)}</span>
                    <span className="so-take-stay">
                      {x.take < x.line.qty && t(x.line.qty - x.take === 1 ? 'sodTakeStaysOne' : 'sodTakeStays', { n: x.line.qty - x.take })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {used.length > 0 && untouched > 0 && (
              <div className="help">
                {t((mode === 'move' ? 'sodTakeNewer' : 'sodTakeOlder') + (untouched === 1 ? 'One' : ''), { n: untouched })}
              </div>
            )}
          </div>
        )}
        {losesTick && (
          <div className="so-take-note"><Icon name="alert" size={14} /> {t('sodTakePacked')}</div>
        )}

        {mode === 'move' && (
          <>
            <div className="help">{t('sodMoveSignoff')}</div>
            {/* Enter in a picker's text box would submit the form with the
                target chosen before the search. */}
            <div
              className="so-take-to"
              onKeyDown={e => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault(); }}
            >
              <div className="so-take-to-head">
                <span>{t('sodMoveTo')}</span>
                <div className="seg" role="group" aria-label={t('sodMoveTo')}>
                  {(['existing', 'new'] as const).map(v => (
                    <button key={v} type="button" className={dest === v ? 'active' : ''} aria-pressed={dest === v} onClick={() => setDest(v)}>
                      {t(v === 'existing' ? 'sodMoveExisting' : 'sodMoveNew')}
                    </button>
                  ))}
                </div>
              </div>
              {dest === 'existing' ? (
                <OpenSellOrderList locale={locale} excludeId={orderId} selectedId={picked?.id ?? null} onPick={setPicked} />
              ) : (
                <>
                  <CustomerPicker customers={customers} value={newCustomer} onChange={setNewCustomer} onCreated={onCustomerCreated} />
                  <div className="help">{t('sodMoveNewHint', { currency })}</div>
                </>
              )}
            </div>
            <div className="so-take-price">
              <label htmlFor="so-take-price">{t('sodMovePrice', { currency })}</label>
              <input
                id="so-take-price"
                className="input mono"
                type="number"
                min={0}
                step="0.01"
                placeholder={t('sodMovePriceKeep')}
                value={priceText}
                onChange={e => setPriceText(e.target.value)}
              />
              {dest === 'existing' && picked?.currency && picked.currency !== currency && (
                <div className="help">{t('sodMoveConverts', { id: picked.id, currency: picked.currency })}</div>
              )}
            </div>
          </>
        )}
      </form>
      <div className="modal-foot so-take-foot">
        <span className="help" role="status">{blocked ?? footNote}</span>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('cancel')}</button>
        <button
          type="submit"
          form="so-take-form"
          className={mode === 'move' ? 'btn primary' : 'btn so-take-remove'}
          disabled={busy || blocked !== null}
        >
          {busy ? t('sodMoving') : action}
        </button>
      </div>
    </Modal>
  );
}
