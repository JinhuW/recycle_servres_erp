import { useEffect, useState } from 'react';
import type { SellOrderFeeType } from '@recycle-erp/shared';
import { FeeTypeField } from '../../../components/FeeTypeField';
import { Icon } from '../../../components/Icon';
import { Modal } from '../../../components/Modal';
import { useMayWork } from '../../../lib/access';
import { acctEntries, acctPatch, fmtBookDay, type AcctRow } from '../../../lib/accounting';
import { api } from '../../../lib/api';
import { fmtDate, fmtMoney, fmtUSD } from '../../../lib/format';
import { useT } from '../../../lib/i18n';
import { feeEditShare, feeLeft, feeLinkPayment, feeUnlink, type SellOrderFee } from '../../../lib/sellOrderFees';
import { useDebouncedValue } from '../../../lib/useDebouncedValue';
import { formatPaymentNo } from '@recycle-erp/shared';

type BankRow = {
  id: string; paymentNo: number | null; postedAt: string; counterparty: string | null; amount: number;
  currency?: string; source: string; category: string; feesUsd?: number;
};

// The payment being shared out: the whole of it, and what other fees hold.
type Bill = { txnId: string; no: string; party: string; total: number; others: number };
type Picked = { kind: 'bank'; bill: Bill } | { kind: 'rmb'; row: AcctRow };

type Candidate = { key: string; at: string; party: string; figure: string; detail: string; pick: Picked };

const PAGE = 30;

// Files a payment already made as a cost of this order. A Business Account
// bill can cover several orders, so this one takes a share of it; an RMB Flow
// entry is one payment for one thing and becomes the fee whole.
export function FeeLinkDialog({ sellOrderId, fee, onClose, onSaved }: {
  sellOrderId: string;
  /** The bank fee being edited. */
  fee?: SellOrderFee;
  onClose: () => void;
  onSaved: (what: 'linked' | 'saved' | 'unlinked') => void;
}) {
  const { t, locale } = useT();
  const [type, setType] = useState<SellOrderFeeType>(fee?.type ?? 'shipping');
  const [name, setName] = useState(fee?.name ?? '');
  const [note, setNote] = useState(fee?.note ?? '');
  const [amount, setAmount] = useState(fee?.amountUsd != null ? fee.amountUsd.toFixed(2) : '');
  const [picked, setPicked] = useState<Picked | null>(() => fee?.payment ? {
    kind: 'bank',
    bill: {
      txnId: fee.payment.txnId, no: formatPaymentNo(fee.payment.paymentNo), party: fee.payment.counterparty ?? '',
      total: fee.payment.amountUsd, others: fee.payment.othersUsd,
    },
  } : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bill = picked?.kind === 'bank' ? picked.bill : null;
  const share = Number(amount);

  const pick = (p: Picked | null) => {
    setPicked(p);
    setAmount(p?.kind === 'bank' ? feeLeft(p.bill.total, p.bill.others).toFixed(2) : '');
    setError(null);
  };

  const run = async (what: 'linked' | 'saved' | 'unlinked', act: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await act();
      onSaved(what);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('saveFailed'));
      setBusy(false);
    }
  };

  const submit = () => {
    if (busy) return;
    const feeName = type === 'other' ? name.trim() : null;
    if (type === 'other' && !feeName) { setError(t('acctErrFeeName')); return; }
    if (!picked) { setError(t('feeErrPick')); return; }
    if (picked.kind === 'rmb') {
      const { row } = picked;
      void run('linked', () => acctPatch(row.id, {
        kind: 'fee', targetId: sellOrderId, feeType: type, feeName, ...(note.trim() ? { note: note.trim() } : {}),
        onlyUnlinked: true, expectedVersion: row.review?.version,
      }));
      return;
    }
    if (!amount.trim() || !Number.isFinite(share) || Math.round(share * 100) <= 0) { setError(t('acctErrAmount')); return; }
    const left = feeLeft(picked.bill.total, picked.bill.others);
    if (Math.round(share * 100) > Math.round(left * 100)) {
      setError(t('feeErrOver', { no: picked.bill.no, left: fmtUSD(left, locale) }));
      return;
    }
    const body = { feeType: type, feeName, amountUsd: Math.round(share * 100) / 100, note: note.trim() || null };
    void (fee ? run('saved', () => feeEditShare(fee.id, body))
      : run('linked', () => feeLinkPayment(picked.bill.txnId, { ...body, sellOrderId })));
  };

  return (
    <Modal onClose={() => { if (!busy) onClose(); }} shellStyle={{ maxWidth: 560 }} ariaLabel={t(fee ? 'feeEditTitle' : 'feeLinkTitle')}>
      <div className="modal-head">
        <div className="modal-title">{t(fee ? 'feeEditTitle' : 'feeLinkTitle')}</div>
        <button type="button" className="btn icon" onClick={onClose} disabled={busy} aria-label={t('close')}>
          <Icon name="x" size={14} />
        </button>
      </div>
      <form id="fee-link-form" className="modal-body" noValidate onSubmit={e => { e.preventDefault(); submit(); }}>
        <div className="acct-form">
          <div>
            <div className="label">{t('feePayment')}</div>
            {!picked ? <FeePaymentSearch onPick={pick} /> : (
              <>
                {bill ? <BillSplit bill={bill} share={Number.isFinite(share) && share > 0 ? share : 0} /> : picked.kind === 'rmb' && (
                  <div className="acct-picked">
                    <span style={{ minWidth: 0 }}>
                      <span className="mono" style={{ fontWeight: 600 }}>{picked.row.id}</span>
                      {picked.row.counterparty && <span style={{ marginLeft: 8 }}>{picked.row.counterparty}</span>}
                      <span className="acct-sub" style={{ whiteSpace: 'normal' }}>
                        {t('feeWholeEntry', { amount: fmtMoney(picked.row.amount, picked.row.currency, locale) })}
                      </span>
                    </span>
                  </div>
                )}
                {!fee && (
                  <button type="button" className="btn sm ghost" style={{ marginTop: 6 }} disabled={busy} onClick={() => pick(null)}>
                    {t('feePickOther')}
                  </button>
                )}
              </>
            )}
          </div>
          {bill && (
            <div className="field">
              <label className="label" htmlFor="fee-share">{t('feeShare')}</label>
              <input id="fee-share" className="input mono" type="number" inputMode="decimal" min="0" step="0.01" value={amount}
                     onChange={e => { setAmount(e.target.value); setError(null); }} />
            </div>
          )}
          <FeeTypeField type={type} name={name} onChange={v => {
            if (v.feeType) setType(v.feeType);
            if (v.feeName !== undefined) setName(v.feeName);
            setError(null);
          }} />
          <div className="field">
            <label className="label" htmlFor="fee-note">{t('acctFieldNote')}</label>
            <textarea id="fee-note" className="input" rows={2} value={note} maxLength={2000} placeholder={t('feeNotePh')}
                      onChange={e => setNote(e.target.value)}
                      style={{ resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5, width: '100%' }} />
          </div>
          {error && <div className="acct-error" role="alert">{error}</div>}
        </div>
      </form>
      <div className="modal-foot">
        {fee && (
          <button type="button" className="btn ghost" style={{ marginRight: 'auto', color: 'var(--neg)' }} disabled={busy}
                  onClick={() => { void run('unlinked', () => feeUnlink(fee.id)); }}>
            {t('feeUnlink')}
          </button>
        )}
        <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('cancel')}</button>
        <button type="submit" form="fee-link-form" className="btn primary" disabled={busy}>
          {busy ? '…' : t(fee ? 'acctSaveEdit' : 'feeLinkAction')}
        </button>
      </div>
    </Modal>
  );
}

/** One bill, and who holds how much of it. */
function BillSplit({ bill, share }: { bill: Bill; share: number }) {
  const { t, locale } = useT();
  const left = feeLeft(bill.total, bill.others + share);
  const pct = (n: number) => `${Math.min(100, Math.max(0, n / bill.total * 100))}%`;
  return (
    <div className="fee-split">
      <div className="fee-split-top">
        <span><span className="mono" style={{ fontWeight: 600 }}>{bill.no}</span> {bill.party}</span>
        <span className="mono">{fmtUSD(bill.total, locale)}</span>
      </div>
      <div className="fee-split-bar" aria-hidden="true">
        {share > 0 && <i className="me" style={{ width: pct(share) }} />}
        {bill.others > 0 && <i style={{ width: pct(bill.others) }} />}
      </div>
      <div className="fee-split-key">
        {share > 0 && <b>{t('feeSplitThis', { amount: fmtUSD(share, locale) })}</b>}
        {bill.others > 0 && <span>{t('feeSplitOthers', { amount: fmtUSD(bill.others, locale) })}</span>}
        <span className={left < 0 ? 'acct-neg' : undefined}>
          {left < 0 ? t('feeSplitOver', { amount: fmtUSD(-left, locale) })
            : left === 0 ? t('feeSplitNone') : t('feeSplitLeft', { amount: fmtUSD(left, locale) })}
        </span>
      </div>
    </div>
  );
}

// Money paid out that nothing claims yet, from each book the viewer works.
function FeePaymentSearch({ onPick }: { onPick: (p: Picked) => void }) {
  const { t, locale } = useT();
  const bank = useMayWork('payments.view');
  const rmb = useMayWork('rmb.view');
  const [query, setQuery] = useState('');
  const q = useDebouncedValue(query, 200).trim();
  const [found, setFound] = useState<{ rows: Candidate[]; more: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setFound(null);
    setError(null);
    const bankRows = async () => {
      const r = await api.get<{ rows: BankRow[]; nextCursor: string | null }>('/api/bank-transactions?' + new URLSearchParams({
        q, direction: 'out', status: 'unlinked', settle: 'settled', limit: String(PAGE),
      }));
      return {
        more: !!r.nextCursor,
        rows: r.rows.filter(b => (b.currency ?? 'USD') === 'USD' && b.paymentNo != null).map((b): Candidate => {
          const total = Math.abs(b.amount);
          const others = b.feesUsd ?? 0;
          const party = b.counterparty ?? b.source;
          const no = formatPaymentNo(b.paymentNo!);
          return {
            key: b.id, at: b.postedAt, party, figure: fmtUSD(feeLeft(total, others), locale),
            detail: [no, fmtDate(b.postedAt, locale), others > 0 ? t('feeLeftOf', { total: fmtUSD(total, locale) }) : null]
              .filter(Boolean).join(' · '),
            pick: { kind: 'bank', bill: { txnId: b.id, no, party, total, others } },
          };
        }),
      };
    };
    const rmbRows = async () => {
      const r = await acctEntries(new URLSearchParams({ q, direction: 'out', unlinked: '1', limit: String(PAGE) }).toString());
      return {
        more: !!r.nextCursor,
        // Money out that lost its PO or case is still that record's money.
        rows: r.rows.filter(e => e.kind === 'other' || e.kind === 'fee').map((e): Candidate => ({
          key: e.id, at: e.occurredOn, party: e.counterparty ?? e.manager.name,
          figure: fmtMoney(e.amount, e.currency, locale),
          detail: [e.id, fmtBookDay(e.occurredOn, locale, true), t('acctMethod_' + e.method), e.note].filter(Boolean).join(' · '),
          pick: { kind: 'rmb', row: e },
        })),
      };
    };
    Promise.all([...(bank ? [bankRows()] : []), ...(rmb ? [rmbRows()] : [])])
      .then(pages => {
        if (alive) setFound({
          rows: pages.flatMap(p => p.rows).sort((a, b) => b.at.localeCompare(a.at)), more: pages.some(p => p.more),
        });
      })
      .catch(e => { if (alive) setError(e instanceof Error ? e.message : t('cpSearchFailed')); });
    return () => { alive = false; };
  }, [q, bank, rmb, locale, t]);

  return (
    <>
      <input className="input" type="search" value={query} autoComplete="off" autoFocus aria-label={t('cpSearchTransactions')}
             placeholder={t('feeSearchPh')} onChange={e => setQuery(e.target.value)}
             onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
      {error ? <div className="acct-error" role="alert">{error}</div>
        : !found ? <div className="acct-hint" role="status">{t('cpSearchLoading')}</div> : (
          <div className="acct-pick-list">
            {found.rows.length === 0 && <div className="acct-empty" style={{ padding: '10px 12px' }}>{t('feeSearchNone')}</div>}
            {found.rows.map(c => (
              <button key={c.key} type="button" className="acct-pick-row fee-pick-row" onClick={() => onPick(c.pick)}>
                <span style={{ minWidth: 0 }}>
                  <strong>{c.party}</strong>
                  <span className="acct-sub fee-pick-detail">{c.detail}</span>
                </span>
                <span className="mono">{c.figure}</span>
              </button>
            ))}
          </div>
        )}
      {found?.more && <div className="acct-hint">{t('feeSearchMore')}</div>}
    </>
  );
}
