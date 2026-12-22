import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { PhHeader } from '../components/PhHeader';
import { useT } from '../lib/i18n';
import { forEachKeysetPage } from '../lib/keysetPages';
import { api } from '../lib/api';
import { handleFetchError } from '../lib/errorToast';
import { useEffectiveUser } from '../lib/tweaks';
import { shareOrCopy } from '../lib/shareOrCopy';
import { fmtUSD0, fmtDateShort } from '../lib/format';
import { listedProfit, orderCost, profitTone, signedUSD0, categoryName, poStatusLabel } from '../lib/orderPresentation';
import { LIFECYCLE_STATUS, ORDER_STATUSES, SOLD_LABEL, isClosedBook, statusTone } from '../lib/status';
import { SoldBadge } from '../components/SoldBadge';
import { categoryFilterOptions } from '../lib/lookups';
import { usePhScrolled } from '../lib/usePhScrolled';
import { takeHashParam } from '../lib/route';
import { RouteLink } from '../components/RouteLink';
import type { OrderSummary } from '../lib/types';
import { PhoneListSkeleton } from '../components/Skeleton';
import { OrderCategoryChips } from '../components/OrderCategoryChips';


// Stable hue (0–359) from an id, so a given warehouse/owner always paints the
// same colour across the list. Feeds the `--h` custom prop on the meta tags.
const hueFromId = (s: string): number => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return ((h % 360) + 360) % 360;
};

type Props = {
  onToast?: (msg: string, kind?: 'success' | 'error') => void;
};

export function Orders({ onToast }: Props) {
  const { t, locale } = useT();
  // Backend scopes the list by effectiveRole; track it here so toggling the
  // manager's role-preview tweak re-fetches instead of leaving stale rows.
  const effRole = useEffectiveUser()?.role;
  const [filter, setFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | string>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolled = usePhScrolled(scrollRef);

  // A Home count opens the list on its stage (`?stage=reviewing`, the same
  // link the desktop list takes), with the other filters cleared so the rows
  // add up to the count that was tapped.
  useEffect(() => {
    const stage = LIFECYCLE_STATUS[takeHashParam('stage') ?? ''];
    if (!stage) return;
    setStatusFilter(stage); setFilter('all'); setShowArchived(false);
  }, []);

  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams();
    // Managers see the whole org's POs here, same as desktop; everyone else
    // stays scoped to their own. The camera capture flow is unaffected — its
    // draft picker pins mine=true itself (MobileApp.startSubmit), so scanned
    // items always land on the manager's own PO.
    const isManager = effRole === 'manager';
    if (!isManager) params.set('mine', 'true');
    if (filter !== 'all') params.set('category', filter);
    if (statusFilter !== 'all') params.set('status', statusFilter);
    // Org-wide, the default view would drown in finished POs — hide Done
    // until its chip asks for it explicitly. A sold PO short of Done stays.
    // A purchaser's own list is short, so "Any status" there means any.
    else if (isManager) params.append('excludeStatus', 'Done');
    if (showArchived) params.set('includeArchived', 'true');
    params.set('limit', '200');
    // The list filters and counts client-side, so it holds every PO in scope;
    // the API's first page alone silently capped it at 50.
    forEachKeysetPage<OrderSummary>(
      cursor => api.get<{ orders: OrderSummary[]; nextCursor: string | null }>(
        `/api/orders?${params}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`,
      ).then(r => ({ items: r.orders, nextCursor: r.nextCursor ?? null })),
      (items, { first }) => {
        if (!alive) return false;
        setOrders(prev => first ? items : [...prev, ...items]);
        setLoadedOnce(true);
      },
    )
      .catch(handleFetchError)
      .finally(() => { if (alive) setLoadedOnce(true); });
    return () => { alive = false; };
  }, [filter, statusFilter, showArchived, effRole]);

  // Profile's "POs submitted" rule: drafts are not purchases yet and archived
  // POs no longer are, so the two screens give the same number.
  const submittedCount = useMemo(
    () => orders.filter(o => o.status !== 'Draft' && !o.archivedAt).length,
    [orders],
  );

  return (
    <>
      <PhHeader
        title={t('ordersHeading')}
        sub={t('ordersSubmitted', { n: submittedCount })}
        scrolled={scrolled}
        trailing={
          <button
            className="ph-icon-btn"
            onClick={() => setSearchOpen(o => !o)}
            aria-label={t('searchOrders')}
            style={{ color: searchOpen ? 'var(--accent-strong)' : undefined }}
          >
            <Icon name={searchOpen ? 'x' : 'search'} size={16} />
          </button>
        }
      />
      <div className="ph-scroll" ref={scrollRef}>
        {searchOpen && (
          <div className="ph-field" style={{ marginTop: 6 }}>
            <input
              className="input"
              autoFocus
              placeholder={t('searchOrders')}
              value={searchQ}
              onChange={e => setSearchQ(e.target.value)}
            />
          </div>
        )}
        <div className="ph-chip-scroller">
          {categoryFilterOptions().map(f => (
            <button key={f} className={'ph-chip-btn ' + (filter === f ? 'active' : '')} onClick={() => setFilter(f)}>
              {f === 'all' ? t('filterAll') : categoryName(f, t)}
            </button>
          ))}
        </div>
        <div className="ph-chip-scroller" style={{ marginTop: -2 }}>
          <button className={'ph-chip-btn ' + (statusFilter === 'all' ? 'active' : '')} onClick={() => setStatusFilter('all')}>
            {t('anyStatus')}
          </button>
          {ORDER_STATUSES.map(s => (
            <button key={s} className={'ph-chip-btn ' + (statusFilter === s ? 'active' : '')} onClick={() => setStatusFilter(s)}>
              {poStatusLabel(s, t)}
            </button>
          ))}
          {/* Not a stage but the flag beside one; the server reads it as such. */}
          {effRole === 'manager' && (
            <button className={'ph-chip-btn ' + (statusFilter === SOLD_LABEL ? 'active' : '')} onClick={() => setStatusFilter(SOLD_LABEL)}>
              {t('soldBadge')}
            </button>
          )}
          <button
            className={'ph-chip-btn ' + (showArchived ? 'active' : '')}
            onClick={() => setShowArchived(v => !v)}
            title={t('includeArchivedHint')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            <Icon name="box" size={11} />
            {t('archivedChip')}
          </button>
        </div>
        {!loadedOnce && <PhoneListSkeleton rows={5} variant="order" />}
        {loadedOnce && orders.length === 0 && (
          <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--fg-subtle)', fontSize: 13 }}>
            {t('noOrdersMatch')}
          </div>
        )}

        {loadedOnce && (() => {
          const q = searchQ.trim().toLowerCase();
          const filtered = q
            ? orders.filter(o =>
                o.id.toLowerCase().includes(q) ||
                (o.warehouse?.short ?? '').toLowerCase().includes(q) ||
                (o.warehouse?.region ?? '').toLowerCase().includes(q) ||
                o.userName.toLowerCase().includes(q)
              )
            : orders;
          // Every PO in scope is already loaded and counted in the header, so
          // the list shows them all; a cap here hid the older ones from view.
          return filtered.map(o => {
          const unpriced = o.unpricedLineCount ?? 0;
          const cost = orderCost(o);
          const profit = listedProfit(o);
          // Rows open the PO rather than expanding: an 18-line PO unfolded
          // taller than the phone, and the edit button sat at the bottom of
          // it. The icon on the right says whether the PO is still the
          // purchaser's to change before they open it.
          // A purchaser's PO under review is view only until they ask to change it.
          const locked = isClosedBook(o.status) || !!o.archivedAt || (effRole !== 'manager' && o.status === 'Reviewing');
          return (
            <div key={o.id} className="ph-order" style={o.archivedAt ? { opacity: 0.6 } : undefined}>
              <div className="ph-order-head">
                <OrderCategoryChips categories={o.categories} max={1} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {/* The id is the row's link, stretched over the card, so
                        the whole card is one target and a real link. */}
                    <RouteLink
                      to={'/purchase-orders/' + o.id}
                      className="mono ph-order-link"
                      aria-label={`${o.id} · ${locked ? t('viewOrder') : t('editOrder')}`}
                      style={{ fontSize: 12.5, fontWeight: 600 }}
                    >
                      {o.id}
                    </RouteLink>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        shareOrCopy({
                          url: `${location.origin}${location.pathname}#/purchase-orders/${o.id}`,
                          title: t('shareOrder'),
                          copiedMsg: t('orderIdCopied'),
                          failedMsg: t('orderIdCopyFailed'),
                          onToast,
                        });
                      }}
                      aria-label={t('shareOrder')}
                      // A 44px target around a 12px glyph; the negative margin
                      // keeps the row from growing to fit it.
                      style={{
                        position: 'relative', zIndex: 1,
                        background: 'transparent', border: 'none', color: 'var(--fg-subtle)', padding: 0, cursor: 'pointer',
                        width: 44, height: 44, margin: '-14px -14px', display: 'grid', placeItems: 'center', flexShrink: 0,
                      }}
                    >
                      <Icon name="paperclip" size={12} />
                    </button>
                    <span style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>· {o.lineCount} {o.lineCount === 1 ? t('item') : t('items')}</span>
                    {o.archivedAt && (
                      <span className="chip muted" style={{ fontSize: 9.5, padding: '1px 5px', lineHeight: 1.3 }}>
                        archived
                      </span>
                    )}
                  </div>
                  <div className="ph-meta-tags">
                    {o.warehouse && (
                      <span
                        className="ph-tag-wh"
                        style={{ ['--h' as string]: hueFromId(o.warehouse.id) }}
                        title={o.warehouse.region ? `${o.warehouse.short} · ${o.warehouse.region}` : o.warehouse.short}
                      >
                        <Icon name="warehouse" size={9} />
                        <span className="ph-tag-wh-label">{o.warehouse.short}</span>
                      </span>
                    )}
                    <span className={'chip ' + statusTone(o.status) + ' dot'}>{poStatusLabel(o.status, t)}</span>
                    <SoldBadge sold={o.sold} />
                    {/* A purchaser's list is all their own; only the
                        org-wide list needs to say whose each PO is. */}
                    {effRole === 'manager' && (
                      <span
                        className="ph-owner-coin"
                        style={{ ['--h' as string]: hueFromId(o.userId) }}
                        title={o.userName}
                      >
                        {o.userInitials}
                      </span>
                    )}
                    <span className="ph-meta-date">{fmtDateShort(o.createdAt, locale)}</span>
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  {/* Cost leads: it is known the moment the lines are typed,
                      while profit waits on someone pricing them. */}
                  <div className="mono" style={{ fontSize: 13, fontWeight: 600 }}>
                    {cost === null ? '—' : fmtUSD0(cost, locale)}
                  </div>
                  <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', marginTop: 1, whiteSpace: 'nowrap' }}>
                    {t('phListProfit')}{' '}
                    {/* Through the shared rule, not a second `< 0`: the desktop
                        table reads it as a class, the phone as a variable, and
                        what counts as a loss has to be decided in one place. */}
                    <span className="mono" style={{ fontWeight: 600, color: profit === null ? undefined : `var(--${profitTone(profit)})` }}>
                      {profit === null ? '—' : signedUSD0(profit, locale)}
                    </span>
                  </div>
                  {/* What the units actually earned, once any have — the
                      figure above stays the projection. Managers only. */}
                  {effRole === 'manager' && o.realized && (
                    <div className="mono" style={{ fontSize: 10.5, marginTop: 1, color: `var(--${profitTone(o.realized.profit)})` }}>
                      {t('realizedShort')} {signedUSD0(o.realized.profit, locale)}
                    </div>
                  )}
                  {/* Profit counts priced lines only. Say how many are not. */}
                  {unpriced > 0 && (
                    <div
                      style={{ fontSize: 10, color: 'var(--warn)', marginTop: 1 }}
                      title={t('unpricedRevenueHint', { n: unpriced, total: o.lineCount })}
                    >
                      {t('grpUnpriced', { n: unpriced })}
                    </div>
                  )}
                </div>
                {/* Whether the PO is still the purchaser's to change, said
                    before they open it. A mark, not a second button: the whole
                    card opens the PO, and a 44px target here squeezed the meta
                    row until its dates were cut off. */}
                <Icon
                  name={locked ? 'eye' : 'edit'}
                  size={15}
                  style={{ flexShrink: 0, color: locked ? 'var(--fg-subtle)' : 'var(--fg-muted)' }}
                />
              </div>
            </div>
          );
          });
        })()}
      </div>
    </>
  );
}
