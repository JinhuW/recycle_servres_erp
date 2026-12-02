// The public buyer catalog at /shop/<token>: what we have free to sell, a cart,
// and an offer form that asks only for contact details. No login and no staff
// shell; one layout for phone and desktop. The token is the link a manager
// copied from Inventory, and a link that was switched off or replaced shows
// the "no longer active" card.
import { useEffect, useMemo, useState } from 'react';
import { useT, systemLang } from './lib/i18n';
import {
  addToCart, cartTargetTotal, cartUnits, fetchCatalog, loadCart, matchesSearch, productTitle,
  reconcileCart, removeLine, saveCart, submitOffer, updateLine,
  type Cart, type CatalogProduct, type Contact,
} from './lib/shop';
import './styles/shop.css';

type Load = { state: 'loading' } | { state: 'gone' } | { state: 'error' } | { state: 'ready'; products: CatalogProduct[] };

const EMPTY_CONTACT: Contact = { name: '', email: '', phone: '', company: '', notes: '' };

export function ShopApp({ token }: { token: string }) {
  const { t, setLang } = useT();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [cart, setCart] = useState<Cart>(() => loadCart(token));
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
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
  const categories = useMemo(() => [...new Set(products.map((p) => p.category))], [products]);
  const shown = products.filter((p) => (!category || p.category === category) && matchesSearch(p, q));
  const inCart = new Map(cart.map((l) => [l.key, l.qty]));

  if (load.state === 'loading') return <div className="shop"><div className="shop-empty">{t('shopLoading')}</div></div>;
  if (load.state === 'gone' || load.state === 'error') {
    return (
      <div className="shop">
        <div className="shop-card shop-notice">
          <h2>{t(load.state === 'gone' ? 'shopGoneTitle' : 'shopErrorTitle')}</h2>
          <p>{t(load.state === 'gone' ? 'shopGoneBody' : 'shopErrorBody')}</p>
          {load.state === 'error' && <button type="button" className="btn" onClick={() => { void refresh(); }}>{t('shopRetry')}</button>}
        </div>
      </div>
    );
  }

  if (sentRef !== undefined) {
    return (
      <div className="shop">
        <div className="shop-card shop-notice">
          <h2>{t('shopThanksTitle')}</h2>
          <p>{sentRef ? t('shopThanksBodyRef', { ref: sentRef }) : t('shopThanksBody')}</p>
          <button type="button" className="btn" onClick={() => { setSentRef(undefined); void refresh(); }}>{t('shopBackToCatalog')}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="shop">
      <header className="shop-head">
        <div>
          <h1>{t('shopTitle')}</h1>
          <p className="shop-sub">{t('shopSubtitle')}</p>
        </div>
        <button type="button" className="btn primary shop-cart-btn" onClick={() => setCartOpen(true)} disabled={cart.length === 0}>
          {t('shopCartButton', { n: cartUnits(cart) })}
        </button>
      </header>

      <div className="shop-tools">
        <input className="input shop-search" type="search" value={q} placeholder={t('shopSearch')}
               onChange={(e) => setQ(e.target.value)} />
        <div className="shop-chips">
          <button type="button" className={`chip${category === null ? ' pos' : ''}`} onClick={() => setCategory(null)}>
            {t('shopAll')} · {products.length}
          </button>
          {categories.map((c) => (
            <button key={c} type="button" className={`chip${category === c ? ' pos' : ''}`} onClick={() => setCategory(c)}>
              {c} · {products.filter((p) => p.category === c).length}
            </button>
          ))}
        </div>
      </div>

      {shown.length === 0
        ? <div className="shop-empty">{t(products.length === 0 ? 'shopNothing' : 'shopNoMatch')}</div>
        : (
          <ul className="shop-grid">
            {shown.map((p) => (
              <ProductCard key={p.key} p={p} inCart={inCart.get(p.key) ?? 0}
                           onAdd={(n) => setCart((c) => addToCart(c, p, n))} />
            ))}
          </ul>
        )}

      {cart.length > 0 && !cartOpen && (
        <button type="button" className="btn primary shop-cart-bar" onClick={() => setCartOpen(true)}>
          {t('shopCartBar', { items: cart.length, n: cartUnits(cart) })}
        </button>
      )}

      {cartOpen && (
        <CartDrawer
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

function ProductCard({ p, inCart, onAdd }: { p: CatalogProduct; inCart: number; onAdd: (n: number) => void }) {
  const { t } = useT();
  const left = p.qty - inCart;
  const [n, setN] = useState(1);
  return (
    <li className="shop-card shop-product">
      {p.image
        ? <img className="shop-img" src={p.image} alt="" loading="lazy" />
        : <div className="shop-img shop-img-none">{p.category}</div>}
      <div className="shop-product-body">
        <div className="shop-cat">{p.category}{p.type ? ` · ${p.type}` : ''}</div>
        <div className="shop-name">{productTitle(p)}</div>
        {p.part_number && <div className="shop-pn">{p.part_number}</div>}
        {p.description && productTitle(p) !== p.description && <div className="shop-desc">{p.description}</div>}
        <div className="shop-meta">
          <span>{t('shopAvailable', { n: p.qty })}</span>
          {p.conditions.length > 0 && <span>{p.conditions.join(' / ')}</span>}
        </div>
      </div>
      <div className="shop-add">
        <input className="input" type="number" min={1} max={Math.max(1, left)} value={n} disabled={left <= 0}
               aria-label={t('shopQty')} onChange={(e) => setN(Math.max(1, Math.min(Number(e.target.value) || 1, Math.max(1, left))))} />
        <button type="button" className="btn accent" disabled={left <= 0} onClick={() => { onAdd(n); setN(1); }}>
          {left <= 0 ? t('shopAllInCart') : inCart > 0 ? t('shopAddMore') : t('shopAdd')}
        </button>
      </div>
    </li>
  );
}

function CartDrawer({ token, cart, byKey, onChange, onClose, onStale, onSent }: {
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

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
    <div className="shop-overlay" onClick={() => { if (!busy) onClose(); }}>
      <aside className="shop-drawer" role="dialog" aria-modal="true" aria-label={t('shopYourOffer')} onClick={(e) => e.stopPropagation()}>
        <div className="shop-drawer-head">
          <h2>{t('shopYourOffer')}</h2>
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy} aria-label={t('shopClose')}>✕</button>
        </div>

        {cart.length === 0
          ? <div className="shop-empty">{t('shopCartEmpty')}</div>
          : (
            <ul className="shop-lines">
              {cart.map((l) => {
                const p = byKey.get(l.key);
                if (!p) return null;
                return (
                  <li key={l.key} className="shop-line">
                    <div className="shop-line-name">
                      <div className="shop-name">{productTitle(p)}</div>
                      <div className="shop-pn">{[p.category, p.part_number].filter(Boolean).join(' · ')}</div>
                    </div>
                    <label className="shop-field-sm">
                      <span>{t('shopQty')}</span>
                      <input className="input" type="number" min={1} max={p.qty} value={l.qty}
                             onChange={(e) => onChange(updateLine(cart, l.key, { qty: Number(e.target.value) }, p.qty))} />
                    </label>
                    <label className="shop-field-sm">
                      <span>{t('shopTargetPrice')}</span>
                      <input className="input" type="number" min={0} step="0.01" inputMode="decimal" placeholder="—" value={l.targetPrice}
                             onChange={(e) => onChange(updateLine(cart, l.key, { targetPrice: e.target.value }, p.qty))} />
                    </label>
                    <button type="button" className="btn ghost sm" onClick={() => onChange(removeLine(cart, l.key))}>{t('shopRemove')}</button>
                  </li>
                );
              })}
            </ul>
          )}
        {total !== null && <div className="shop-total">{t('shopTargetTotal', { total: total.toFixed(2) })}</div>}
        <p className="shop-hint">{t('shopPriceHint')}</p>

        <form className="shop-form" onSubmit={(e) => { void submit(e); }}>
          <h3>{t('shopContactTitle')}</h3>
          <label><span>{t('shopName')} *</span><input className="input" required maxLength={120} autoComplete="name" value={contact.name} onChange={set('name')} /></label>
          <label><span>{t('shopEmail')} *</span><input className="input" required type="email" maxLength={120} autoComplete="email" value={contact.email} onChange={set('email')} /></label>
          <label><span>{t('shopPhone')}</span><input className="input" type="tel" maxLength={40} autoComplete="tel" value={contact.phone} onChange={set('phone')} /></label>
          <label><span>{t('shopCompany')}</span><input className="input" maxLength={120} autoComplete="organization" value={contact.company} onChange={set('company')} /></label>
          <label><span>{t('shopNotes')}</span><textarea className="textarea" rows={3} maxLength={2000} value={contact.notes} onChange={set('notes')} /></label>
          {/* No person sees this field; a bot fills it. */}
          <input className="shop-hp" tabIndex={-1} autoComplete="off" aria-hidden="true" name="rs_hp" value={trap} onChange={(e) => setTrap(e.target.value)} />
          {error && <div className="shop-error" role="alert">{error}</div>}
          <button type="submit" className="btn primary" disabled={busy || cart.length === 0}>
            {busy ? t('shopSending') : t('shopSend')}
          </button>
        </form>
      </aside>
    </div>
  );
}
