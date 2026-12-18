// The open sell orders, searchable: what Inventory's "Add to sell order" and a
// sell order's "Move to another sell order" pick from.

import { useEffect, useMemo, useState } from 'react';
import { Icon } from './Icon';
import { api } from '../lib/api';
import { handleFetchError } from '../lib/errorToast';
import { useT } from '../lib/i18n';
import { fmtUSD0, fmtDateShort } from '../lib/format';
import { sellOrderStatuses } from '../lib/lookups';
import { openSellOrders, type SellOrderPick } from '../lib/openSellOrders';
import { forEachKeysetPage } from '../lib/keysetPages';

const toneFor = (s: string) => sellOrderStatuses.find(o => o.id === s)?.tone ?? 'muted';

export function OpenSellOrderList({ locale, onPick, selectedId, excludeId, autoFocus }: {
  locale: string;
  onPick: (order: SellOrderPick) => void;
  // Set where a pick is confirmed by another button rather than acted on.
  selectedId?: string | null;
  excludeId?: string;
  autoFocus?: boolean;
}) {
  const { t } = useT();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<SellOrderPick[] | null>(null);

  useEffect(() => {
    let alive = true;
    // A page is the newest orders of every status, so the open ones can sit
    // past any single page — walk them all.
    forEachKeysetPage<SellOrderPick>(
      cursor => api.get<{ rows: SellOrderPick[]; nextCursor: string | null }>(
        `/api/sell-orders?limit=200${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`,
      ).then(r => ({ items: r.rows, nextCursor: r.nextCursor })),
      (items, { first }) => {
        if (!alive) return false;
        setRows(prev => (first || !prev ? items : [...prev, ...items]));
      },
    ).catch(e => { if (alive) { setRows(prev => prev ?? []); handleFetchError(e); } });
    return () => { alive = false; };
  }, []);

  const visible = useMemo(
    () => openSellOrders(rows ?? [], q).filter(o => o.id !== excludeId),
    [rows, q, excludeId],
  );

  return (
    <>
      <div className="so-pick-search">
        <Icon name="search" size={14} />
        <input
          className="input"
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder={t('invAddToSoSearch')}
          aria-label={t('invAddToSoSearch')}
          autoFocus={autoFocus}
        />
      </div>
      <div className="so-pick-list">
        {rows === null ? (
          <div className="so-pick-empty">{t('invAddToSoLoading')}</div>
        ) : visible.length === 0 ? (
          <div className="so-pick-empty">{t(q.trim() ? 'sodNoMatches' : 'invAddToSoEmpty')}</div>
        ) : visible.map(o => (
          <button
            key={o.id}
            type="button"
            className="so-pick-row"
            aria-pressed={selectedId === undefined ? undefined : selectedId === o.id}
            onClick={() => onPick(o)}
          >
            <span className="mono so-pick-id">{o.id}</span>
            <span className="so-pick-who">
              <span className="so-pick-name">{o.customer.name}</span>
              <span className="so-pick-meta">
                {t('invAddToSoMeta', { lines: o.lineCount, units: o.qty })} · {fmtDateShort(o.createdAt, locale)}
              </span>
            </span>
            <span className="mono">{fmtUSD0(o.total, locale)}</span>
            <span className={'chip dot ' + toneFor(o.status)}>{o.status}</span>
          </button>
        ))}
      </div>
    </>
  );
}
