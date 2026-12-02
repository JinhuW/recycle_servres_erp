// The public buyer catalog at /shop/<token>: what we have free to sell, filters
// by the specs buyers shop by, a cart, and an offer form that asks only for
// contact details. No login and no staff shell. The token is the link a
// manager copied from Inventory; a link that was switched off or replaced shows
// the "no longer active" card.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useT, systemLang } from './lib/i18n';
import {
  addToCart, cartTargetTotal, cartUnits, fetchCatalog, loadCart, matchesSearch, productTitle,
  reconcileCart, removeLine, saveCart, submitOffer, updateLine,
  type Cart, type CatalogProduct, type Contact,
} from './lib/shop';
import {
  buildFacets, facetFields, matchesSelection, pruneSelection, selectionCount, toggle,
  type FacetField, type Selection,
} from './lib/shopFacets';
import './styles/shop.css';

type Load = { state: 'loading' } | { state: 'gone' } | { state: 'error' } | { state: 'ready'; products: CatalogProduct[] };
type Sort = 'stock' | 'part';

const EMPTY_CONTACT: Contact = { name: '', email: '', phone: '', company: '', notes: '' };
const FACET_PREVIEW = 8;

export function ShopApp({ token }: { token: string }) {
  const { t, setLang } = useT();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [cart, setCart] = useState<Cart>(() => loadCart(token));
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection>({});
  const [sort, setSort] = useState<Sort>('stock');
  const [cartOpen, setCartOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sentRef, setSentRef] = useState<string | null | undefined>(undefined);

  useEffect(() => { setLang(systemLang()); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = async (): Promise<CatalogProduct[] | null> => {
    try {
      const r = await fetchCatalog(token);
      if (!r.ok) { setLoad({ state: r.status === 404 ? 'gone' : 'error' }); return null; }
      setLoad({ state: 'ready', products: r.products });
      setCart((c) => reconcileCart(c, r.products));
      return r.products;
    } catch {
      setLoad({ state: 'error' });
      return null;
    }
  };
  useEffect(() => { void refresh(); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { saveCart(token, cart); }, [token, cart]);

  const products = load.state === 'ready' ? load.products : [];
  const byKey = useMemo(() => new Map(products.map((p) => [p.key, p])), [products]);
  const categories = useMemo(() => {
    const n = new Map<string, number>();
    for (const p of products) n.set(p.category, (n.get(p.category) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]);
  }, [products]);

  const fields = facetFields(category);
  const inCategory = useMemo(
    () => products.filter((p) => (!category || p.category === category) && matchesSearch(p, q)),
    [products, category, q],
  );
  const facets = useMemo(() => buildFacets(inCategory, fields, sel), [inCategory, fields, sel]);
  const shown = useMemo(() => {
    const list = inCategory.filter((p) => matchesSelection(p, sel));
    return sort === 'stock'
      ? [...list].sort((a, b) => b.qty - a.qty)
      : [...list].sort((a, b) => (a.part_number ?? productTitle(a)).localeCompare(b.part_number ?? productTitle(b)));
  }, [inCategory, sel, sort]);
  const inCart = new Map(cart.map((l) => [l.key, l.qty]));
  const picked = selectionCount(sel);

  const pickCategory = (c: string | null) => {
    setCategory(c);
    setSel((s) => pruneSelection(s, facetFields(c)));
  };
  const clearAll = () => { setSel({}); setQ(''); };

  if (load.state === 'loading') {
    return <div className="shop"><ShopBand /><div className="shop-status">{t('shopLoading')}</div></div>;
  }
  if (load.state === 'gone' || load.state === 'error') {
    return (
      <div className="shop">
        <ShopBand />
        <div className="shop-notice">
          <h2>{t(load.state === 'gone' ? 'shopGoneTitle' : 'shopErrorTitle')}</h2>
          <p>{t(load.state === 'gone' ? 'shopGoneBody' : 'shopErrorBody')}</p>
          {load.state === 'error' && <button type="button" className="shop-btn" onClick={() => { void refresh(); }}>{t('shopRetry')}</button>}
        </div>
      </div>
    );
  }
  if (sentRef !== undefined) {
    return (
      <div className="shop">
        <ShopBand />
        <div className="shop-notice">
          <h2>{t('shopThanksTitle')}</h2>
          <p>{sentRef ? t('shopThanksBodyRef', { ref: sentRef }) : t('shopThanksBody')}</p>
          <button type="button" className="shop-btn" onClick={() => { setSentRef(undefined); void refresh(); }}>{t('shopBackToCatalog')}</button>
        </div>
      </div>
    );
  }

  const rail = (
    <FilterRail
      categories={categories} total={products.length} category={category} onCategory={pickCategory}
      facets={facets} sel={sel} onToggle={(f, v) => setSel((s) => toggle(s, f, v))}
    />
  );

  return (
    <div className="shop">
      <ShopBand
        right={cart.length > 0 ? (
          <button type="button" className="shop-btn gold shop-offer-btn" onClick={() => setCartOpen(true)}>
            {t('shopYourOffer')}
            <span className="shop-count">{cartUnits(cart)}</span>
          </button>
        ) : null}
      />

      <div className="shop-body">
        <aside className="shop-rail" aria-label={t('shopFilters')}>{rail}</aside>

        <main className="shop-main">
          <div className="shop-toolbar">
            <input className="shop-search" type="search" value={q} placeholder={t('shopSearch')}
                   aria-label={t('shopSearch')} onChange={(e) => setQ(e.target.value)} />
            <button type="button" className="shop-btn shop-filters-btn" onClick={() => setFiltersOpen(true)}>
              {picked > 0 ? t('shopFiltersN', { n: picked }) : t('shopFilters')}
            </button>
            <label className="shop-sort">
              <span>{t('shopSortBy')}</span>
              <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                <option value="stock">{t('shopSortStock')}</option>
                <option value="part">{t('shopSortPart')}</option>
              </select>
            </label>
          </div>

          <div className="shop-summary">
            <span className="shop-result">{t('shopResults', { n: shown.length })}</span>
            {(Object.keys(sel) as FacetField[]).flatMap((f) => (sel[f] ?? []).map((v) => (
              <button key={`${f}:${v}`} type="button" className="shop-pill" onClick={() => setSel((s) => toggle(s, f, v))}
                      aria-label={t('shopRemoveFilter', { value: v })}>
                {v}<span aria-hidden="true">✕</span>
              </button>
            )))}
            {(picked > 0 || q) && <button type="button" className="shop-link" onClick={clearAll}>{t('shopClearFilters')}</button>}
          </div>

          {shown.length === 0 ? (
            <div className="shop-status">
              <p>{t(products.length === 0 ? 'shopNothing' : 'shopNoMatch')}</p>
              {products.length > 0 && <button type="button" className="shop-btn" onClick={clearAll}>{t('shopClearFilters')}</button>}
            </div>
          ) : (
            <ul className="shop-list">
              {shown.map((p) => (
                <ProductRow key={p.key} p={p} inCart={inCart.get(p.key) ?? 0}
                            onAdd={(n) => setCart((c) => addToCart(c, p, n))} />
              ))}
            </ul>
          )}
        </main>
      </div>

      {cart.length > 0 && !cartOpen && (
        <button type="button" className="shop-btn gold shop-cart-bar" onClick={() => setCartOpen(true)}>
          {t('shopCartBar', { items: cart.length, n: cartUnits(cart) })}
        </button>
      )}

      {filtersOpen && (
        <Sheet side="left" label={t('shopFilters')} onClose={() => setFiltersOpen(false)}>
          <div className="shop-sheet-head">
            <h2>{t('shopFilters')}</h2>
            <button type="button" className="shop-icon-btn" onClick={() => setFiltersOpen(false)} aria-label={t('shopClose')}>✕</button>
          </div>
          {rail}
          <div className="shop-sheet-foot">
            {picked > 0 && <button type="button" className="shop-link" onClick={() => setSel({})}>{t('shopClearFilters')}</button>}
            <button type="button" className="shop-btn gold" onClick={() => setFiltersOpen(false)}>{t('shopShowResults', { n: shown.length })}</button>
          </div>
        </Sheet>
      )}

      {cartOpen && (
        <CartSheet
          token={token} cart={cart} byKey={byKey}
          onChange={setCart}
          onClose={() => setCartOpen(false)}
          onStale={refresh}
          onSent={(ref) => { setCart([]); setCartOpen(false); setSentRef(ref); }}
        />
      )}
    </div>
  );
}

function ShopBand({ right }: { right?: React.ReactNode }) {
  const { t } = useT();
  return (
    <header className="shop-band">
      <div className="shop-band-inner">
        <div>
          <div className="shop-brand">Recycle Servers</div>
          <h1 className="shop-title">{t('shopTitle')}</h1>
          <p className="shop-lede">{t('shopSubtitle')}</p>
        </div>
        {right}
      </div>
      <div className="shop-fingers" aria-hidden="true" />
    </header>
  );
}

function FilterRail({ categories, total, category, onCategory, facets, sel, onToggle }: {
  categories: [string, number][];
  total: number;
  category: string | null;
  onCategory: (c: string | null) => void;
  facets: ReturnType<typeof buildFacets>;
  sel: Selection;
  onToggle: (f: FacetField, v: string) => void;
}) {
  const { t } = useT();
  return (
    <div className="shop-filters">
      <fieldset className="shop-facet">
        <legend>{t('shopCategory')}</legend>
        <div className="shop-cats">
          {[[null, total] as [string | null, number], ...categories].map(([c, n]) => (
            <label key={c ?? '*'} className={`shop-cat${category === c ? ' on' : ''}`}>
              <input type="radio" name="shop-category" checked={category === c} onChange={() => onCategory(c)} />
              <span>{c ?? t('shopAll')}</span>
              <span className="shop-n">{n}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {facets.map((f) => <FacetGroup key={f.field} facet={f} picked={sel[f.field] ?? []} onToggle={(v) => onToggle(f.field, v)} />)}
    </div>
  );
}

function FacetGroup({ facet, picked, onToggle }: {
  facet: ReturnType<typeof buildFacets>[number];
  picked: string[];
  onToggle: (v: string) => void;
}) {
  const { t } = useT();
  const [all, setAll] = useState(false);
  const values = all ? facet.values : facet.values.slice(0, FACET_PREVIEW);
  return (
    <fieldset className="shop-facet">
      <legend>{t(`shopFacet_${facet.field}`)}</legend>
      <div className="shop-chips">
        {values.map(({ value, count }) => {
          const on = picked.includes(value);
          return (
            <button key={value} type="button" className={`shop-chip${on ? ' on' : ''}`} aria-pressed={on}
                    disabled={!on && count === 0} onClick={() => onToggle(value)}>
              <span>{value}</span><span className="shop-n">{count}</span>
            </button>
          );
        })}
      </div>
      {facet.values.length > FACET_PREVIEW && (
        <button type="button" className="shop-link" onClick={() => setAll((a) => !a)}>
          {all ? t('shopShowFewer') : t('shopShowAll', { n: facet.values.length })}
        </button>
      )}
    </fieldset>
  );
}

function ProductRow({ p, inCart, onAdd }: { p: CatalogProduct; inCart: number; onAdd: (n: number) => void }) {
  const { t } = useT();
  const left = p.qty - inCart;
  const [n, setN] = useState(1);
  const qty = Math.min(n, Math.max(1, left));
  const title = productTitle(p);
  return (
    <li className="shop-row">
      {p.image
        ? <img className="shop-thumb" src={p.image} alt="" loading="lazy" />
        : <div className="shop-thumb shop-thumb-none" aria-hidden="true">{p.category}</div>}
      <div className="shop-row-main">
        <div className="shop-pn">{p.part_number ?? title}</div>
        {p.part_number && <div className="shop-spec">{title}</div>}
        {p.conditions.length > 0 && (
          <div className="shop-sub">
            {p.conditions.map((c) => <span key={c} className="shop-cond">{c}</span>)}
          </div>
        )}
      </div>
      <div className="shop-row-buy">
        <div className="shop-free"><strong>{p.qty}</strong> {t('shopFree')}</div>
        <div className="shop-buy-controls">
          <div className="shop-stepper" role="group" aria-label={t('shopQty')}>
            <button type="button" onClick={() => setN(Math.max(1, qty - 1))} disabled={left <= 0 || qty <= 1} aria-label={t('shopLess')}>−</button>
            <input type="number" min={1} max={Math.max(1, left)} value={qty} disabled={left <= 0} aria-label={t('shopQty')}
                   onChange={(e) => setN(Math.max(1, Math.min(Number(e.target.value) || 1, Math.max(1, left))))} />
            <button type="button" onClick={() => setN(Math.min(left, qty + 1))} disabled={left <= 0 || qty >= left} aria-label={t('shopMore')}>+</button>
          </div>
          <button type="button" className="shop-btn gold" disabled={left <= 0} onClick={() => { onAdd(qty); setN(1); }}>
            {left <= 0 ? t('shopAllInCart') : t('shopAdd')}
          </button>
        </div>
        {inCart > 0 && <div className="shop-incart">{t('shopInOffer', { n: inCart })}</div>}
      </div>
    </li>
  );
}

function Sheet({ side, label, onClose, busy = false, children }: {
  side: 'left' | 'right'; label: string; onClose: () => void; busy?: boolean; children: React.ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      prev?.focus?.();
    };
  }, [busy, onClose]);
  return (
    <div className="shop-overlay" onClick={() => { if (!busy) onClose(); }}>
      <aside ref={ref} tabIndex={-1} className={`shop-sheet ${side}`} role="dialog" aria-modal="true" aria-label={label}
             onClick={(e) => e.stopPropagation()}>
        {children}
      </aside>
    </div>
  );
}

function CartSheet({ token, cart, byKey, onChange, onClose, onStale, onSent }: {
  token: string;
  cart: Cart;
  byKey: Map<string, CatalogProduct>;
  onChange: (c: Cart) => void;
  onClose: () => void;
  onStale: () => Promise<CatalogProduct[] | null>;
  onSent: (ref: string | null) => void;
}) {
  const { t } = useT();
  const [contact, setContact] = useState<Contact>(EMPTY_CONTACT);
  const [trap, setTrap] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = cartTargetTotal(cart);

  const set = (k: keyof Contact) => (e: { target: { value: string } }) => setContact((c) => ({ ...c, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || cart.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const r = await submitOffer(token, cart, contact, trap);
      if (r.ok) { onSent(r.ref); return; }
      if (r.status === 409) {
        // Stock moved while they shopped: bring the cart down to what is left.
        const fresh = await onStale();
        if (fresh) onChange(reconcileCart(cart, fresh));
        setError(t('shopErrStock'));
      } else if (r.status === 429) {
        setError(t('shopErrBusy'));
      } else if (r.status === 404) {
        setError(t('shopGoneBody'));
      } else {
        setError(r.error || t('shopErrorBody'));
      }
    } catch {
      setError(t('shopErrorBody'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet side="right" label={t('shopYourOffer')} onClose={onClose} busy={busy}>
      <div className="shop-sheet-head">
        <h2>{t('shopYourOffer')}</h2>
        <button type="button" className="shop-icon-btn" onClick={onClose} disabled={busy} aria-label={t('shopClose')}>✕</button>
      </div>

      {cart.length === 0
        ? <div className="shop-status">{t('shopCartEmpty')}</div>
        : (
          <ul className="shop-lines">
            {cart.map((l) => {
              const p = byKey.get(l.key);
              if (!p) return null;
              return (
                <li key={l.key} className="shop-line">
                  <div className="shop-line-name">
                    <div className="shop-pn sm">{p.part_number ?? productTitle(p)}</div>
                    <div className="shop-line-spec">{p.part_number ? productTitle(p) : p.category}</div>
                  </div>
                  <label className="shop-field-sm">
                    <span>{t('shopQty')}</span>
                    <input type="number" min={1} max={p.qty} value={l.qty}
                           onChange={(e) => onChange(updateLine(cart, l.key, { qty: Number(e.target.value) }, p.qty))} />
                  </label>
                  <label className="shop-field-sm">
                    <span>{t('shopTargetPrice')}</span>
                    <span className="shop-money">
                      <span aria-hidden="true">$</span>
                      <input type="number" min={0} step="0.01" inputMode="decimal" placeholder={t('shopPriceOpen')} value={l.targetPrice}
                             onChange={(e) => onChange(updateLine(cart, l.key, { targetPrice: e.target.value }, p.qty))} />
                    </span>
                  </label>
                  <button type="button" className="shop-link danger" onClick={() => onChange(removeLine(cart, l.key))}>{t('shopRemove')}</button>
                </li>
              );
            })}
          </ul>
        )}
      <div className="shop-offer-foot">
        <p>{t('shopPriceHint')}</p>
        {total !== null && <strong>{t('shopTargetTotal', { total: total.toFixed(2) })}</strong>}
      </div>

      <form className="shop-form" onSubmit={(e) => { void submit(e); }}>
        <h3>{t('shopContactTitle')}</h3>
        <div className="shop-form-grid">
          <label><span>{t('shopName')}</span><input required maxLength={120} autoComplete="name" value={contact.name} onChange={set('name')} /></label>
          <label><span>{t('shopEmail')}</span><input required type="email" maxLength={120} autoComplete="email" value={contact.email} onChange={set('email')} /></label>
          <label><span>{t('shopPhone')} <em>{t('shopOptional')}</em></span><input type="tel" maxLength={40} autoComplete="tel" value={contact.phone} onChange={set('phone')} /></label>
          <label><span>{t('shopCompany')} <em>{t('shopOptional')}</em></span><input maxLength={120} autoComplete="organization" value={contact.company} onChange={set('company')} /></label>
        </div>
        <label><span>{t('shopNotes')} <em>{t('shopOptional')}</em></span><textarea rows={3} maxLength={2000} value={contact.notes} onChange={set('notes')} /></label>
        {/* No person sees this field; a bot fills it. */}
        <input className="shop-hp" tabIndex={-1} autoComplete="off" aria-hidden="true" name="rs_hp" value={trap} onChange={(e) => setTrap(e.target.value)} />
        {error && <div className="shop-error" role="alert">{error}</div>}
        <button type="submit" className="shop-btn gold wide" disabled={busy || cart.length === 0}>
          {busy ? t('shopSending') : t('shopSend')}
        </button>
      </form>
    </Sheet>
  );
}
