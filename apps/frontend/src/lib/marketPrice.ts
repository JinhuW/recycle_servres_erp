// The price a manager typed into the manual market-price dialog, or null when
// it can't be saved. Blank must not read as 0 (Number('') is 0): that recorded
// a $0 market price and zeroed the part's max buy. Zero is refused too, as the
// price-sheet import refuses it; a part has no free market price.
export function parseManualPrice(text: string): number | null {
  if (text.trim() === '') return null;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// What a sell price allows us to pay and still keep the target margin; the
// same rule the server applies to the stored price.
export function maxBuyAt(price: number, targetMargin: number): number {
  return +(price * (1 - targetMargin)).toFixed(2);
}

// How the last price we paid sits against the max buy. Paying a little over
// the ceiling still leaves most of the margin, and flagging every such row red
// made the colour mean nothing. Red is kept for a buy that gave away more than
// half the target margin (at 30% that is paying over 85% of the sell price,
// about 21% over the ceiling); anything in between reads as a warning.
export type PaidTone = 'none' | 'on' | 'over' | 'material';
export function paidTone(paid: number | null, maxBuy: number | null, targetMargin: number): PaidTone {
  if (paid == null || maxBuy == null) return 'none';
  if (paid <= maxBuy) return 'on';
  const sell = maxBuy / (1 - targetMargin);
  return paid > sell * (1 - targetMargin / 2) ? 'material' : 'over';
}

// The best price we already know for a part, to start the manual-price field
// from: the recorded one, else the average, the team's own recent sales, or
// eBay's lowest sale. `source` says which, so the dialog can name it.
export type PriceHint = { price: number; source: 'last' | 'avg' | 'internal' | 'ebay' } | null;
export function priceHint(row: {
  lastPrice: number | null; avgSell: number | null;
  internalSales: { avgPrice: number | null }; ebaySold: { price: number | null };
}): PriceHint {
  if (row.lastPrice != null) return { price: row.lastPrice, source: 'last' };
  if (row.avgSell != null) return { price: row.avgSell, source: 'avg' };
  if (row.internalSales.avgPrice != null) return { price: +row.internalSales.avgPrice.toFixed(2), source: 'internal' };
  if (row.ebaySold.price != null) return { price: row.ebaySold.price, source: 'ebay' };
  return null;
}
