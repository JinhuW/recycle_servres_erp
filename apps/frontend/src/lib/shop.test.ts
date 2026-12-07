import { describe, it, expect } from 'vitest';
import {
  addToCart, cartTargetTotal, cartUnits, commitQty, matchesSearch, photoUrl, productPhotos, productTitle, reconcileCart,
  removeLine, shopPath, shopTokenFromPath, shopView, updateLine, type CatalogProduct,
} from './shop';

const product = (key: string, qty: number, extra: Partial<CatalogProduct> = {}): CatalogProduct => ({
  key, category: 'RAM', brand: 'Samsung', capacity: '32GB', generation: 'DDR4', type: 'Server',
  classification: 'RDIMM', rank: '2Rx4', speed: '2933', interface: null, form_factor: null,
  description: null, part_number: 'M393A4K40CB2-CVF', conditions: ['Used'], qty, image: null, ...extra,
});

describe('shopTokenFromPath', () => {
  it('reads the token from /shop/<token> and nothing else', () => {
    expect(shopTokenFromPath('/shop/AbC_def-123456789')).toBe('AbC_def-123456789');
    expect(shopTokenFromPath('/shop/AbC_def-123456789/')).toBe('AbC_def-123456789');
    expect(shopTokenFromPath('/shop/')).toBeNull();
    expect(shopTokenFromPath('/shop/short')).toBeNull();
    expect(shopTokenFromPath('/shop/abcdefghij/extra')).toBeNull();
    expect(shopTokenFromPath('/inventory')).toBeNull();
  });

  it('knows the cart page from the list', () => {
    expect(shopTokenFromPath('/shop/AbC_def-123456789/cart')).toBe('AbC_def-123456789');
    expect(shopView('/shop/AbC_def-123456789/cart')).toBe('cart');
    expect(shopView('/shop/AbC_def-123456789/cart/')).toBe('cart');
    expect(shopView('/shop/AbC_def-123456789')).toBe('list');
    expect(shopTokenFromPath('/shop/AbC_def-123456789/carts')).toBeNull();
    expect(shopPath('AbC_def-123456789', 'cart')).toBe('/shop/AbC_def-123456789/cart');
    expect(shopPath('AbC_def-123456789', 'list')).toBe('/shop/AbC_def-123456789');
  });
});

describe('photos', () => {
  it('resizes on our image host and leaves any other URL alone', () => {
    expect(photoUrl('https://static.recycleservers.com/label-scans/a-label.jpg', 160))
      .toBe('https://static.recycleservers.com/cdn-cgi/image/width=160,quality=75,format=auto,fit=scale-down/label-scans/a-label.jpg');
    expect(photoUrl('https://static.recycleservers.com/cdn-cgi/image/width=9/x.jpg', 160))
      .toBe('https://static.recycleservers.com/cdn-cgi/image/width=9/x.jpg');
    expect(photoUrl('https://elsewhere.example/x.jpg', 160)).toBe('https://elsewhere.example/x.jpg');
  });

  it('always asks the catalog photo route for one of its widths, never the bare original', () => {
    const u = 'https://erp.example/api/public/catalog/AbC_def-123456789/photos/p0b4c2c64-4a8e-4c11-9f0e-1d2b3c4d5e6f';
    expect(photoUrl(u, 160)).toBe(`${u}?w=320`);
    expect(photoUrl(u, 320)).toBe(`${u}?w=320`);
    expect(photoUrl(u, 640)).toBe(`${u}?w=800`);
    expect(photoUrl(u, 1600)).toBe(`${u}?w=1600`);
    expect(photoUrl(u, 3200)).toBe(`${u}?w=3200`);
    expect(photoUrl(u, 5000)).toBe(`${u}?w=3200`);
    expect(photoUrl(`${u}?w=800`, 160)).toBe(`${u}?w=800`);
  });

  it('falls back to the single image from an older backend', () => {
    expect(productPhotos(product('a', 1, { image: 'https://x/1.jpg' }))).toEqual(['https://x/1.jpg']);
    expect(productPhotos(product('a', 1, { image: 'https://x/1.jpg', images: ['https://x/1.jpg', 'https://x/2.jpg'] })))
      .toEqual(['https://x/1.jpg', 'https://x/2.jpg']);
    expect(productPhotos(product('a', 1))).toEqual([]);
  });
});

describe('cart', () => {
  const a = product('a', 5);
  const b = product('b', 2);

  it('adds, tops up, and never goes past what is free', () => {
    let cart = addToCart([], a, 3);
    expect(cart).toEqual([{ key: 'a', qty: 3, targetPrice: '' }]);
    cart = addToCart(cart, a, 4);
    expect(cart[0].qty).toBe(5);
    cart = addToCart(cart, b, 9);
    expect(cartUnits(cart)).toBe(7);
  });

  it('clamps an edited quantity to 1..available', () => {
    const cart = addToCart([], a, 1);
    expect(updateLine(cart, 'a', { qty: 99 }, a.qty)[0].qty).toBe(5);
    expect(updateLine(cart, 'a', { qty: 0 }, a.qty)[0].qty).toBe(1);
    expect(updateLine(cart, 'a', { targetPrice: '12.5' }, a.qty)[0]).toEqual({ key: 'a', qty: 1, targetPrice: '12.5' });
    expect(removeLine(cart, 'a')).toEqual([]);
  });

  it('commits a typed quantity: empty or junk keeps the last one, a number is held to 1..available', () => {
    expect(commitQty('', 3, 5)).toBe(3);
    expect(commitQty('  ', 3, 5)).toBe(3);
    expect(commitQty('abc', 3, 5)).toBe(3);
    expect(commitQty('4', 3, 5)).toBe(4);
    expect(commitQty('99', 3, 5)).toBe(5);
    expect(commitQty('0', 3, 5)).toBe(1);
    expect(commitQty('-2', 3, 5)).toBe(1);
    expect(commitQty('2.7', 3, 5)).toBe(2);
  });

  it('follows the catalog: gone products drop, short ones come down', () => {
    const cart = [{ key: 'a', qty: 5, targetPrice: '' }, { key: 'b', qty: 2, targetPrice: '3' }];
    expect(reconcileCart(cart, [product('a', 3)])).toEqual([{ key: 'a', qty: 3, targetPrice: '' }]);
  });

  it('totals only the lines with a price', () => {
    expect(cartTargetTotal([{ key: 'a', qty: 2, targetPrice: '' }])).toBeNull();
    expect(cartTargetTotal([
      { key: 'a', qty: 2, targetPrice: '10.25' },
      { key: 'b', qty: 3, targetPrice: '' },
      { key: 'c', qty: 1, targetPrice: 'x' },
    ])).toBe(20.5);
  });
});

describe('search and titles', () => {
  it('names a product by its spec, falling back to description or part number', () => {
    expect(productTitle(product('a', 1))).toBe('Samsung 32GB DDR4 2933 RDIMM 2Rx4');
    const bare = product('b', 1, { brand: null, capacity: null, generation: null, speed: null, classification: null, rank: null, description: 'Xeon Gold 6248R' });
    expect(productTitle(bare)).toBe('Xeon Gold 6248R');
  });

  it('matches every word anywhere in the product', () => {
    const p = product('a', 1);
    expect(matchesSearch(p, '')).toBe(true);
    expect(matchesSearch(p, 'samsung 32gb')).toBe(true);
    expect(matchesSearch(p, 'm393a4k40')).toBe(true);
    expect(matchesSearch(p, 'samsung ddr5')).toBe(false);
  });

  it('finds a group by any member part number', () => {
    // A RAM family shows a wildcard label; a DDR5 spec group whose lots differ shows none.
    const family = product('f', 4, {
      part_number: 'M393A2K43BB1-CTD*', part_numbers: ['M393A2K43BB1-CTD', 'M393A2K43BB1-CTD7Q'],
    });
    expect(matchesSearch(family, 'm393a2k43bb1-ctd7q')).toBe(true);
    const spec = product('s', 6, {
      generation: 'DDR5', speed: '4800', part_number: null, part_numbers: ['M321R4GA0BB0-CQK', 'HMCG88MEBRA107N'],
    });
    expect(matchesSearch(spec, 'hmcg88mebra107n')).toBe(true);
    expect(matchesSearch(spec, 'm321r4ga0bb0')).toBe(true);
    expect(matchesSearch(spec, 'mta36asf')).toBe(false);
  });
});
