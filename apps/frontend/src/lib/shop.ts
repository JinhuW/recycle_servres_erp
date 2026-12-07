// The public buyer catalog's client and cart. No session: plain fetches to
// /api/public/catalog, which needs no CSRF header and sends no cookie back.
import { SHOP_PATH } from './shellPaths';

export type CatalogProduct = {
  key: string;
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
  part_number: string | null;
  /** Every member's part number; part_number is null or a family label once lots differ. */
  part_numbers?: string[];
  conditions: string[];
  qty: number;
  image: string | null;
  /** Label scan first, then photos of the goods. Absent from a backend older than the cart page. */
  images?: string[];
};

export type CartLine = { key: string; qty: number; targetPrice: string };
export type Cart = CartLine[];

export type Contact = { name: string; email: string; phone: string; company: string; notes: string };

export function shopTokenFromPath(pathname: string): string | null {
  return SHOP_PATH.exec(pathname)?.[1] ?? null;
}

export type ShopView = 'list' | 'cart';

export function shopView(pathname: string): ShopView {
  return SHOP_PATH.exec(pathname)?.[2] ? 'cart' : 'list';
}

export function shopPath(token: string, view: ShopView): string {
  return view === 'cart' ? `/shop/${token}/cart` : `/shop/${token}`;
}

export function productPhotos(p: CatalogProduct): string[] {
  return p.images ?? (p.image ? [p.image] : []);
}

// Label photos are 200 KB+ phone shots, so a list of hundreds asks for small
// copies. The catalog's own photo route re-encodes every photo at one of its
// widths, so a request is rounded up to the next one, capped at the largest.
// Cloudflare resizes on our image host. Any other URL is served as is.
const IMAGE_HOST = 'https://static.recycleservers.com/';
const CATALOG_PHOTO = /\/api\/public\/catalog\/[^/?#]+\/photos\/[^/?#]+$/;
const CATALOG_PHOTO_WIDTHS = [320, 800, 1600, 3200];

export function photoUrl(url: string, width: number): string {
  if (CATALOG_PHOTO.test(url)) {
    const w = CATALOG_PHOTO_WIDTHS.find((x) => x >= width) ?? CATALOG_PHOTO_WIDTHS[CATALOG_PHOTO_WIDTHS.length - 1];
    return `${url}?w=${w}`;
  }
  if (!url.startsWith(IMAGE_HOST) || url.startsWith(`${IMAGE_HOST}cdn-cgi/`)) return url;
  return `${IMAGE_HOST}cdn-cgi/image/width=${width},quality=75,format=auto,fit=scale-down/${url.slice(IMAGE_HOST.length)}`;
}

/** "Samsung 32GB DDR4 2933 RDIMM 2Rx4" — what a buyer reads as the item's name. */
export function productTitle(p: CatalogProduct): string {
  // A CPU's spec is only its brand; its model is in the description.
  const name = [p.brand, p.capacity, p.generation, p.speed, p.classification, p.rank, p.interface, p.form_factor, p.description]
    .filter(Boolean).join(' ');
  return name || p.part_number || p.category;
}

export function matchesSearch(p: CatalogProduct, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [p.category, productTitle(p), p.description, p.part_number, ...(p.part_numbers ?? []), p.type, ...p.conditions]
    .filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

const clamp = (n: number, max: number) => Math.max(1, Math.min(Math.floor(n) || 1, Math.max(1, max)));

/**
 * What a quantity box settles on when the buyer is done typing: their number
 * held to 1..max, or the last good value when the box is empty or not a number.
 */
export function commitQty(text: string, last: number, max: number): number {
  const n = Number(text);
  if (text.trim() === '' || !Number.isFinite(n)) return last;
  return clamp(n, max);
}

/** Adds `qty` of a product, or tops up its line, never past what is free. */
export function addToCart(cart: Cart, p: CatalogProduct, qty = 1): Cart {
  const cur = cart.find((l) => l.key === p.key);
  if (cur) return cart.map((l) => (l.key === p.key ? { ...l, qty: clamp(l.qty + qty, p.qty) } : l));
  return [...cart, { key: p.key, qty: clamp(qty, p.qty), targetPrice: '' }];
}

export function updateLine(cart: Cart, key: string, patch: Partial<Omit<CartLine, 'key'>>, max: number): Cart {
  return cart.map((l) => (l.key === key
    ? { ...l, ...patch, qty: patch.qty === undefined ? l.qty : clamp(patch.qty, max) }
    : l));
}

export function removeLine(cart: Cart, key: string): Cart {
  return cart.filter((l) => l.key !== key);
}

/**
 * The cart against the catalog as it is now: lines for products gone from it
 * drop, and a quantity above what is left comes down to it.
 */
export function reconcileCart(cart: Cart, products: CatalogProduct[]): Cart {
  const byKey = new Map(products.map((p) => [p.key, p]));
  return cart
    .filter((l) => byKey.has(l.key))
    .map((l) => ({ ...l, qty: clamp(l.qty, byKey.get(l.key)!.qty) }));
}

export function cartUnits(cart: Cart): number {
  return cart.reduce((n, l) => n + l.qty, 0);
}

/** The buyer's own total at their target prices, over the lines that name one. */
export function cartTargetTotal(cart: Cart): number | null {
  let total = 0;
  let any = false;
  for (const l of cart) {
    const p = Number(l.targetPrice);
    if (l.targetPrice.trim() === '' || !Number.isFinite(p) || p < 0) continue;
    total += p * l.qty;
    any = true;
  }
  return any ? Math.round(total * 100) / 100 : null;
}

const cartKey = (token: string) => `rs.shopCart.${token}`;

export function loadCart(token: string): Cart {
  try {
    const v = JSON.parse(localStorage.getItem(cartKey(token)) ?? '[]') as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((l): l is CartLine => !!l && typeof l.key === 'string' && Number.isInteger(l.qty) && l.qty > 0)
      .map((l) => ({ key: l.key, qty: l.qty, targetPrice: typeof l.targetPrice === 'string' ? l.targetPrice : '' }));
  } catch { return []; }
}

export function saveCart(token: string, cart: Cart): void {
  try {
    if (cart.length === 0) localStorage.removeItem(cartKey(token));
    else localStorage.setItem(cartKey(token), JSON.stringify(cart));
  } catch { /* private mode: the cart lives for the visit */ }
}

export type FetchCatalogResult = { ok: true; products: CatalogProduct[] } | { ok: false; status: number };

export async function fetchCatalog(token: string): Promise<FetchCatalogResult> {
  const r = await fetch(`/api/public/catalog/${encodeURIComponent(token)}`, { credentials: 'omit' });
  if (!r.ok) return { ok: false, status: r.status };
  const body = await r.json() as { products: CatalogProduct[] };
  return { ok: true, products: body.products };
}

export type SubmitResult =
  | { ok: true; ref: string | null }
  | { ok: false; status: number; error: string; unavailable?: { key: string; available: number }[] };

export async function submitOffer(token: string, cart: Cart, contact: Contact, trap: string): Promise<SubmitResult> {
  const r = await fetch(`/api/public/catalog/${encodeURIComponent(token)}/offer`, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...contact,
      rs_hp: trap,
      lines: cart.map((l) => ({
        key: l.key, qty: l.qty, target_price: l.targetPrice.trim() === '' ? null : Number(l.targetPrice),
      })),
    }),
  });
  const body = await r.json().catch(() => ({})) as { ref?: string | null; error?: string; unavailable?: { key: string; available: number }[] };
  if (r.ok) return { ok: true, ref: body.ref ?? null };
  return { ok: false, status: r.status, error: body.error ?? '', unavailable: body.unavailable };
}
