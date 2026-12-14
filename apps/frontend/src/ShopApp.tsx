// The public buyer catalog at /shop/<token>: what we have free to sell, filters
// by the specs buyers shop by, photos, and a cart page at /shop/<token>/cart
// with an offer form that asks only for contact details. No login and no staff shell. The token is the link a
// manager copied from Inventory; a link that was switched off or replaced shows
// the "no longer active" card.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useEscapeKey } from './lib/useEscapeKey';
import { useFocusTrap } from './lib/useFocusTrap';
import { useT } from './lib/i18n';
import {
  addToCart, cartTargetTotal, cartUnits, commitQty, fetchCatalog, loadCart, matchesSearch, photoUrl, productPhotos,
  productTitle, reconcileCart, removeLine, saveCart, shopPath, shopView, submitOffer, updateLine,
  type Cart, type CatalogProduct, type Contact, type ShopView,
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
  const { t } = useT();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [cart, setCart] = useState<Cart>(() => loadCart(token));
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection>({});
  const [sort, setSort] = useState<Sort>('stock');
  const [view, setView] = useState<ShopView>(() => shopView(window.location.pathname));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [viewer, setViewer] = useState<{ p: CatalogProduct; i: number } | null>(null);
  const listScroll = useRef(0);
  const [sentRef, setSentRef] = useState<string | null | undefined>(undefined);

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

  // The cart is a page of its own, so Back returns to the list where the buyer
  // left it: filters live in this component, and the scroll is put back.
  const go = useCallback((next: ShopView) => {
    if (next === 'cart') listScroll.current = window.scrollY;
    window.history.pushState(null, '', shopPath(token, next));
    setView(next);
  }, [token]);
  useEffect(() => {
    const onPop = () => setView(shopView(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    window.scrollTo(0, view === 'list' ? listScroll.current : 0);
  }, [view]);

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
          <button type="button" className="shop-btn" onClick={() => { setSentRef(undefined); go('list'); void refresh(); }}>{t('shopBackToCatalog')}</button>
        </div>
      </div>
    );
  }

  const photoViewer = viewer && (
    <PhotoViewer p={viewer.p} start={viewer.i} onClose={() => setViewer(null)} />
  );

  if (view === 'cart') {
    return (
      <div className="shop">
        <ShopBand />
        <CartPage
          token={token} cart={cart} byKey={byKey}
          onChange={setCart}
          onBack={() => go('list')}
          onPhoto={(p) => setViewer({ p, i: 0 })}
          onStale={refresh}
          onSent={(ref) => { setCart([]); setSentRef(ref); }}
        />
        {photoViewer}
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
          <button type="button" className="shop-btn gold shop-offer-btn" onClick={() => go('cart')}>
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
                            onAdd={(n) => setCart((c) => addToCart(c, p, n))}
                            onPhoto={(i) => setViewer({ p, i })} />
              ))}
            </ul>
          )}
        </main>
      </div>

      {cart.length > 0 && (
        <button type="button" className="shop-btn gold shop-cart-bar" onClick={() => go('cart')}>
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

      {photoViewer}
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

function ProductRow({ p, inCart, onAdd, onPhoto }: {
  p: CatalogProduct; inCart: number; onAdd: (n: number) => void; onPhoto: (i: number) => void;
}) {
  const { t } = useT();
  const left = p.qty - inCart;
  const [n, setN] = useState(1);
  const qty = Math.min(n, Math.max(1, left));
  const title = productTitle(p);
  return (
    <li className="shop-row">
      <Thumb p={p} onOpen={() => onPhoto(0)} />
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
            <QtyInput value={qty} max={left} disabled={left <= 0} onCommit={setN} />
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

// Holds what the buyer types until they leave the box or press Enter, so
// clearing it to type a new number doesn't snap it back to 1 first.
function QtyInput({ value, max, disabled = false, onCommit }: {
  value: number; max: number; disabled?: boolean; onCommit: (n: number) => void;
}) {
  const { t } = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    onCommit(commitQty(draft, value, max));
    setDraft(null);
  };
  return (
    <input type="number" min={1} max={Math.max(1, max)} value={draft ?? value} disabled={disabled} aria-label={t('shopQty')}
           onChange={(e) => setDraft(e.target.value)} onBlur={commit}
           onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
  );
}

// What every shop overlay needs: Escape through the shared stack, so one press
// closes the top layer only; Tab kept inside; the page behind held still; and
// focus back on the opener when it closes. The focus and scroll part runs on
// mount only: re-running it whenever the parent re-rendered pulled focus back
// to the panel each time a filter inside the sheet was toggled.
function useOverlay(ref: RefObject<HTMLElement | null>, onEscape: () => void) {
  useEscapeKey(onEscape);
  useFocusTrap(ref);
  // Read during the first render: by the time effects run, focus may have moved.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    const panel = ref.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus();
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [ref, opener]);
}

// Closes on a click that both starts and ends on the backdrop itself. A drag
// that starts inside (selecting text) and is released over the backdrop
// fires its click there too, and must not close the overlay.
function useBackdropClose(onClose: () => void) {
  const pressed = useRef(false);
  return {
    onMouseDown: (e: React.MouseEvent) => { pressed.current = e.target === e.currentTarget; },
    onClick: (e: React.MouseEvent) => {
      if (e.target === e.currentTarget && pressed.current) onClose();
      pressed.current = false;
    },
  };
}

function Sheet({ side, label, onClose, busy = false, children }: {
  side: 'left' | 'right'; label: string; onClose: () => void; busy?: boolean; children: React.ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const close = () => { if (!busy) onClose(); };
  useOverlay(ref, close);
  const backdrop = useBackdropClose(close);
  return (
    <div className="shop-overlay" {...backdrop}>
      <aside ref={ref} tabIndex={-1} className={`shop-sheet ${side}`} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </aside>
    </div>
  );
}

// A product's first photo, resized, opening the viewer; "+n" says more wait there.
// The server turns a burst of thumbnails it can't queue away with a 503, and a
// browser never asks for an <img> again; one more try, a few seconds on, is
// what fills those in. The remount is the new request: a 503 is not cached.
const THUMB_RETRY_MS = 5_000;

function Thumb({ p, onOpen }: { p: CatalogProduct; onOpen: () => void }) {
  const { t } = useT();
  const [attempt, setAttempt] = useState(0);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (retry.current) clearTimeout(retry.current); }, []);
  const photos = productPhotos(p);
  if (photos.length === 0) return <div className="shop-thumb shop-thumb-none" aria-hidden="true">{p.category}</div>;
  const onError = () => {
    if (attempt === 0 && !retry.current) retry.current = setTimeout(() => setAttempt(1), THUMB_RETRY_MS);
  };
  return (
    <button type="button" className="shop-thumb" onClick={onOpen}
            aria-label={t('shopViewPhotos', { name: p.part_number ?? productTitle(p) })}>
      <img key={attempt} src={photoUrl(photos[0], 160)} srcSet={`${photoUrl(photos[0], 160)} 1x, ${photoUrl(photos[0], 320)} 2x`}
           alt="" loading="lazy" decoding="async" onError={onError} />
      {photos.length > 1 && <span className="shop-thumb-more" aria-hidden="true">+{photos.length - 1}</span>}
    </button>
  );
}

function PhotoViewer({ p, start, onClose }: { p: CatalogProduct; start: number; onClose: () => void }) {
  const { t } = useT();
  const photos = productPhotos(p);
  const [i, setI] = useState(Math.min(start, photos.length - 1));
  // Clicking the photo magnifies it at that spot, so a buyer can read the
  // label's part and serial numbers; moving pans, a second click zooms back out.
  const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const step = useCallback((d: number) => {
    setZoom(null);
    setI((x) => (x + d + photos.length) % photos.length);
  }, [photos.length]);
  const at = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 };
  };
  // Escape zooms back out first, and closes only from the unzoomed view.
  useOverlay(ref, () => { if (zoom) setZoom(null); else onClose(); });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step]);
  const backdrop = useBackdropClose(onClose);
  const many = photos.length > 1;
  return (
    <div ref={ref} tabIndex={-1} className="shop-viewer" role="dialog" aria-modal="true"
         aria-label={t('shopViewPhotos', { name: p.part_number ?? productTitle(p) })} {...backdrop}>
      <figure>
        <button type="button" className={`shop-viewer-stage${zoom ? ' zoomed' : ''}`}
                aria-label={t(zoom ? 'shopZoomOut' : 'shopZoomIn')} aria-pressed={!!zoom}
                onClick={(e) => setZoom(zoom ? null : at(e))}
                onMouseMove={(e) => { if (zoom) setZoom(at(e)); }}>
          <img key={photos[i]} src={photoUrl(photos[i], zoom ? 3200 : 1600)} alt=""
               style={zoom ? { transformOrigin: `${zoom.x}% ${zoom.y}%` } : undefined} />
        </button>
        <figcaption>
          <span className="shop-pn sm">{p.part_number ?? productTitle(p)}</span>
          {p.part_number && <span>{productTitle(p)}</span>}
          {many && <span className="shop-viewer-n">{t('shopPhotoOf', { i: i + 1, n: photos.length })}</span>}
        </figcaption>
      </figure>
      {many && (
        <>
          <button type="button" className="shop-viewer-nav prev" aria-label={t('shopPrevPhoto')}
                  onClick={(e) => { e.stopPropagation(); step(-1); }}>‹</button>
          <button type="button" className="shop-viewer-nav next" aria-label={t('shopNextPhoto')}
                  onClick={(e) => { e.stopPropagation(); step(1); }}>›</button>
        </>
      )}
      <button type="button" className="shop-viewer-close" aria-label={t('shopClose')} onClick={onClose}>✕</button>
    </div>
  );
}

function CartPage({ token, cart, byKey, onChange, onBack, onPhoto, onStale, onSent }: {
  token: string;
  cart: Cart;
  byKey: Map<string, CatalogProduct>;
  onChange: (c: Cart) => void;
  onBack: () => void;
  onPhoto: (p: CatalogProduct) => void;
  onStale: () => Promise<CatalogProduct[] | null>;
  onSent: (ref: string | null) => void;
}) {
  const { t } = useT();
  const [contact, setContact] = useState<Contact>(EMPTY_CONTACT);
  const [trap, setTrap] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = cartTargetTotal(cart);
  const lines = cart.flatMap((l) => {
    const p = byKey.get(l.key);
    return p ? [{ l, p }] : [];
  });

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

  const head = (
    <div className="shop-cart-head">
      <button type="button" className="shop-link shop-back" onClick={onBack}>‹ {t('shopBackToParts')}</button>
      <h2>{t('shopYourOffer')}</h2>
      {lines.length > 0 && (
        <p>{t('shopCartItems', { n: lines.length })} · {t('shopCartUnits', { n: cartUnits(cart) })}</p>
      )}
    </div>
  );

  if (lines.length === 0) {
    return (
      <main className="shop-cart">
        {head}
        <div className="shop-notice left">
          <h2>{t('shopCartEmpty')}</h2>
          <p>{t('shopCartEmptyBody')}</p>
          <button type="button" className="shop-btn gold" onClick={onBack}>{t('shopBackToParts')}</button>
        </div>
      </main>
    );
  }

  return (
    <main className="shop-cart">
      {head}
      <div className="shop-cart-grid">
        <section className="shop-cart-items" aria-label={t('shopYourOffer')}>
          <div className="shop-cart-cols" aria-hidden="true">
            <span>{t('shopColItem')}</span>
            <span>{t('shopQty')}</span>
            <span>{t('shopTargetPrice')}</span>
            <span>{t('shopColSubtotal')}</span>
          </div>
          <ul className="shop-cart-list">
            {lines.map(({ l, p }) => {
              const price = Number(l.targetPrice);
              const priced = l.targetPrice.trim() !== '' && Number.isFinite(price) && price >= 0;
              return (
                <li key={l.key} className="shop-cart-row">
                  <Thumb p={p} onOpen={() => onPhoto(p)} />
                  <div className="shop-cart-name">
                    <div className="shop-pn sm">{p.part_number ?? productTitle(p)}</div>
                    <div className="shop-line-spec">{p.part_number ? productTitle(p) : p.category}</div>
                    <div className="shop-sub">
                      {p.conditions.map((c) => <span key={c} className="shop-cond">{c}</span>)}
                      <span className="shop-cart-stock">{p.qty} {t('shopFree')}</span>
                    </div>
                  </div>
                  <div className="shop-stepper" role="group" aria-label={t('shopQty')}>
                    <button type="button" onClick={() => onChange(updateLine(cart, l.key, { qty: l.qty - 1 }, p.qty))}
                            disabled={l.qty <= 1} aria-label={t('shopLess')}>−</button>
                    <QtyInput value={l.qty} max={p.qty}
                              onCommit={(n) => onChange(updateLine(cart, l.key, { qty: n }, p.qty))} />
                    <button type="button" onClick={() => onChange(updateLine(cart, l.key, { qty: l.qty + 1 }, p.qty))}
                            disabled={l.qty >= p.qty} aria-label={t('shopMore')}>+</button>
                  </div>
                  <label className="shop-money">
                    <span aria-hidden="true">$</span>
                    <input type="number" min={0} step="0.01" inputMode="decimal" placeholder={t('shopPriceOpen')}
                           value={l.targetPrice} aria-label={t('shopTargetPrice')}
                           onChange={(e) => onChange(updateLine(cart, l.key, { targetPrice: e.target.value }, p.qty))} />
                  </label>
                  <div className="shop-cart-sub">
                    {priced ? `$${(price * l.qty).toFixed(2)}` : <span className="shop-muted">{t('shopPriceOpen')}</span>}
                  </div>
                  <button type="button" className="shop-link danger shop-cart-remove"
                          onClick={() => onChange(removeLine(cart, l.key))}>{t('shopRemove')}</button>
                </li>
              );
            })}
          </ul>
          <div className="shop-offer-foot">
            <p>{t('shopPriceHint')}</p>
            {total !== null && <strong>{t('shopTargetTotal', { total: total.toFixed(2) })}</strong>}
          </div>
        </section>

        <form className="shop-form shop-cart-form" onSubmit={(e) => { void submit(e); }}>
          <h3>{t('shopContactTitle')}</h3>
          <label><span>{t('shopName')}</span><input required maxLength={120} autoComplete="name" value={contact.name} onChange={set('name')} /></label>
          <label><span>{t('shopEmail')}</span><input required type="email" maxLength={120} autoComplete="email" value={contact.email} onChange={set('email')} /></label>
          <label><span>{t('shopPhone')} <em>{t('shopOptional')}</em></span><input type="tel" maxLength={40} autoComplete="tel" value={contact.phone} onChange={set('phone')} /></label>
          <label><span>{t('shopCompany')} <em>{t('shopOptional')}</em></span><input maxLength={120} autoComplete="organization" value={contact.company} onChange={set('company')} /></label>
          <label><span>{t('shopNotes')} <em>{t('shopOptional')}</em></span><textarea rows={3} maxLength={2000} value={contact.notes} onChange={set('notes')} /></label>
          {/* No person sees this field; a bot fills it. */}
          <input className="shop-hp" tabIndex={-1} autoComplete="off" aria-hidden="true" name="rs_hp" value={trap} onChange={(e) => setTrap(e.target.value)} />
          {error && <div className="shop-error" role="alert">{error}</div>}
          <button type="submit" className="shop-btn gold wide" disabled={busy}>
            {busy ? t('shopSending') : t('shopSend')}
          </button>
        </form>
      </div>
    </main>
  );
}
