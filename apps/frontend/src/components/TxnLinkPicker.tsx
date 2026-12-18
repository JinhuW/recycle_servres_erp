import { useEffect, useId, useState } from 'react';
import { useT } from '../lib/i18n';
import { useDebouncedValue } from '../lib/useDebouncedValue';
import { ConfirmDialog } from '../pages/desktop/settings/dialogs';
import '../styles/accounting.css';

export type TxnPage<R> = { rows: R[]; nextCursor: string | null };

type Props<R> = {
  /** One page of what can be linked. Keep it stable: a new one searches again. */
  search: (q: string, cursor?: string) => Promise<TxnPage<R>>;
  /** Files the picked row. What it throws shows under the list. */
  link: (row: R) => Promise<void>;
  describe: (row: R) => { party: string; detail: string; id: string; figure: string };
  confirm: (row: R) => string;
  placeholder: string;
  hint: string;
  /** The search runs only while it is shown. */
  active?: boolean;
  disabled?: boolean;
  onBusy?: (busy: boolean) => void;
};

// The search over payments nothing claims yet, and the confirm that files the
// picked one against the record on the page.
export function TxnLinkPicker<R extends { id: string }>({
  search, link, describe, confirm, placeholder, hint, active = true, disabled = false, onBusy,
}: Props<R>) {
  const { t } = useT();
  const id = useId();
  const [query, setQuery] = useState('');
  const settled = useDebouncedValue(query, 200).trim();
  const [results, setResults] = useState<TxnPage<R> | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusyState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept apart from a search's error, which the re-search after it clears.
  const [linkError, setLinkError] = useState<string | null>(null);
  const [selected, setSelected] = useState<R | null>(null);
  const [generation, setGeneration] = useState(0);
  const setBusy = (b: boolean) => { setBusyState(b); onBusy?.(b); };

  useEffect(() => {
    if (!active) return;
    let alive = true;
    setLoading(true);
    setResults(null);
    setError(null);
    search(settled).then(r => { if (alive) setResults(r); })
      .catch(e => { if (alive) setError(e instanceof Error ? e.message : t('cpSearchFailed')); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [active, search, settled, generation, t]);

  const onConfirm = async () => {
    if (!selected || busy) return;
    setBusy(true);
    setLinkError(null);
    try {
      await link(selected);
    } catch (e) {
      setLinkError(e instanceof Error ? e.message : t('saveFailed'));
    } finally {
      // After a refusal too: the row listed is behind the server's, and a
      // retry with it would be refused again.
      setGeneration(v => v + 1);
      setSelected(null);
      setBusy(false);
    }
  };

  const more = async (cursor: string) => {
    setBusy(true);
    try {
      const r = await search(settled, cursor);
      setResults(prev => prev && ({ rows: [...prev.rows, ...r.rows], nextCursor: r.nextCursor }));
    } catch (e) { setError(e instanceof Error ? e.message : t('cpSearchFailed')); }
    finally { setBusy(false); }
  };

  const off = busy || disabled;
  return (
    <>
      <label className="label" htmlFor={id}>{t('cpSearchTransactions')}</label>
      <input id={id} className="input" type="search" value={query} disabled={off} autoComplete="off"
             placeholder={placeholder}
             onChange={e => { setQuery(e.target.value); setLinkError(null); }} />
      <div className="acct-hint">{hint}</div>
      {loading ? <div className="acct-hint" role="status">{t('cpSearchLoading')}</div> : results && (
        <div className="acct-pick-list commission-search-results">
          {results.rows.length === 0 && <div className="acct-empty">{t('cpNoTransactions')}</div>}
          {results.rows.map(row => {
            const d = describe(row);
            return (
              <button key={row.id} type="button" className="acct-pick-row commission-search-row" disabled={off}
                      onClick={() => setSelected(row)}>
                <span className="commission-search-info">
                  <strong>{d.party}</strong>
                  <span className="acct-sub">{d.detail}</span>
                  <span className="acct-sub mono">{d.id}</span>
                </span>
                <span className="mono">{d.figure}</span>
                <span className="commission-link-label">{t('cpLinkPayment')}</span>
              </button>
            );
          })}
          {results.nextCursor && (
            <button type="button" className="btn sm" disabled={off} onClick={() => { void more(results.nextCursor!); }}>
              {t('cpMoreTransactions')}
            </button>
          )}
        </div>
      )}
      {(linkError ?? error) && <div className="acct-error" role="alert">{linkError ?? error}</div>}
      {selected && (
        <ConfirmDialog title={t('cpLinkPayment')} busy={busy} message={confirm(selected)} confirmLabel={t('cpLinkPayment')}
                       onCancel={() => { if (!busy) setSelected(null); }} onConfirm={() => { void onConfirm(); }} />
      )}
    </>
  );
}
