// USD + date formatters lifted from data.jsx so values render the same as the
// prototype.
//
// All formatters accept an optional `locale` string (e.g. 'zh-CN' or 'en-US').
// Call sites obtain it via `useT().locale` from i18n.tsx. Defaults to 'en-US'
// when omitted.

const fmt = (n: number | null | undefined, locale = 'en-US') =>
  n == null
    ? '—'
    : n.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// The sign goes before the symbol: `-$120`, never `$-120`. A negative reaches
// these from any net figure — a PO whose only linked payment is a refund.
const signed = (n: number, symbol: string, digits: string) =>
  (n < 0 ? '-' : '') + symbol + digits;

export const fmtUSD = (n: number | null | undefined, locale = 'en-US') =>
  n == null ? '—' : signed(n, '$', fmt(Math.abs(n), locale));

export const fmt0 = (n: number | null | undefined, locale = 'en-US') =>
  n == null ? '—' : Math.round(n).toLocaleString(locale);

export const fmtUSD0 = (n: number | null | undefined, locale = 'en-US') =>
  n == null ? '—' : signed(Math.round(n), '$', fmt0(Math.abs(n), locale));

// Signed money for bank ledgers, where the sign carries meaning (out vs back
// in), so a plus is rendered too — fmtUSD shows only a minus. In the
// transaction's own currency: a EUR payment shown as dollars reads as a
// different amount.
export function fmtSigned(n: number, locale: string, currency = 'USD'): string {
  return (n < 0 ? '−' : '+') + fmtMoney(Math.abs(n), currency, locale);
}

export const fmtBytes = (n: number): string =>
  n < 1024 ? `${n} B`
  : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB`
  : `${(n / 1024 / 1024).toFixed(1)} MB`;

export const CURRENCY_SYMBOL: Record<string, string> = { USD: '$', CNY: '¥' };

export const fmtMoney = (
  n: number | null | undefined,
  currency: string,
  locale = 'en-US',
) => {
  if (n == null) return '—';
  const sym = CURRENCY_SYMBOL[currency];
  return signed(n, sym ?? `${currency} `, fmt(Math.abs(n), locale));
};

export const fmtMoney0 = (
  n: number | null | undefined,
  currency: string,
  locale = 'en-US',
) => {
  if (n == null) return '—';
  const sym = CURRENCY_SYMBOL[currency];
  return signed(Math.round(n), sym ?? `${currency} `, fmt0(Math.abs(n), locale));
};

/** A sell order's list Total. A Worker can go live before the backend it calls
 *  sends `nativeTotal`, and the only total that backend has is in USD. */
export const fmtOrderTotal0 = (
  native: number | null | undefined,
  currency: string,
  usd: number,
  locale = 'en-US',
) => (native == null ? fmtUSD0(usd, locale) : fmtMoney0(native, currency, locale));

export const fmtDate = (d: Date | string, locale = 'en-US') =>
  new Date(d).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UTC_MIDNIGHT_RE = /T00:00(:00(\.0+)?)?(Z|\+00:?00)$/;

/** True for a value that names a calendar day rather than an instant: a bare
 *  'YYYY-MM-DD', or that date's UTC-midnight round trip through a timestamp
 *  column (how carrier ETAs are stored). */
export const isCalendarDay = (s: string) => DATE_ONLY_RE.test(s) || UTC_MIDNIGHT_RE.test(s);

/** A bare 'YYYY-MM-DD' is a calendar date. `new Date()` parses it as UTC
 *  midnight, which local time shows as the day before anywhere west of UTC,
 *  so it is formatted in UTC; any other value is an instant shown locally. */
export const fmtDateShort = (d: Date | string, locale = 'en-US') =>
  new Date(d).toLocaleDateString(locale, {
    month: 'short', day: 'numeric',
    ...(typeof d === 'string' && DATE_ONLY_RE.test(d) ? { timeZone: 'UTC' } : {}),
  });

/** The viewer's local calendar day of an instant, 'YYYY-MM-DD', for grouping a
 *  feed under day headers that fmtDate prints in local time. Slicing
 *  toISOString() would file evening events under the next (UTC) day. */
export const localDayKey = (d: Date | string): string => {
  const x = new Date(d);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}`;
};

/** Like fmtDateShort for a value that may be a calendar day stored as UTC
 *  midnight, such as a carrier ETA. Only use it where the field is known to
 *  hold dates: a real event at 00:00 UTC would be read as its UTC day. */
export const fmtCalendarDayShort = (d: string, locale = 'en-US') =>
  new Date(d).toLocaleDateString(locale, {
    month: 'short', day: 'numeric',
    ...(isCalendarDay(d) ? { timeZone: 'UTC' } : {}),
  });

// Canonical part number for *grouping* — the key that decides whether two PO
// lines are the same product. Re-exported here because this is where the rest
// of the app reaches for formatting helpers; the rule itself is shared with the
// backend, which keys its market-lookup answers with it and mirrors it in SQL.
export { canonicalPartNumber } from '@recycle-erp/shared';

// Built-in Intl.RelativeTimeFormat localises "just now / 5m ago / 2d ago" into
// every browser locale we care about, so we don't need to ship dictionary
// entries for each unit. `numeric: 'auto'` produces "now" / "刚刚" for 0s.
const RTF_CACHE = new Map<string, Intl.RelativeTimeFormat>();
function getRtf(locale: string): Intl.RelativeTimeFormat {
  let rtf = RTF_CACHE.get(locale);
  if (!rtf) {
    rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
    RTF_CACHE.set(locale, rtf);
  }
  return rtf;
}

export const relTime = (d: Date | string, locale = 'en-US'): string => {
  const date = new Date(d);
  const diff = (Date.now() - date.getTime()) / 1000;
  const rtf = getRtf(locale);
  if (diff < 60) return rtf.format(0, 'second');
  if (diff < 3600) return rtf.format(-Math.floor(diff / 60), 'minute');
  if (diff < 86400) return rtf.format(-Math.floor(diff / 3600), 'hour');
  if (diff < 86400 * 7) return rtf.format(-Math.floor(diff / 86400), 'day');
  return fmtDateShort(date, locale);
};
