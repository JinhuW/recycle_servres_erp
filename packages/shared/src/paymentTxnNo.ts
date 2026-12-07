// How people read a payment and its transactions: `PAY-<n>` for a payment
// (bank_payments.payment_no) and `TX-<n>` for one Mercury or PayPal
// transaction in it (bank_transactions.txn_no). The backend parses what a link
// or a search sends, the frontend prints it, and both must agree on the shape.
export const PAYMENT_NO_PREFIX = 'PAY-';
export const TXN_NO_PREFIX = 'TX-';

export function formatPaymentNo(n: number | string): string {
  return `${PAYMENT_NO_PREFIX}${n}`;
}

export function formatTxnNo(n: number | string): string {
  return `${TXN_NO_PREFIX}${n}`;
}

// Capped at 15 digits, so a hand-typed link can't 500 the bigint cast.
function parseWith(prefix: RegExp, s: string): number | null {
  const m = prefix.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

// `PAY-123`, `pay123` or a bare `123`.
export function parsePaymentNo(s: string): number | null {
  return parseWith(/^\s*(?:pay-?)?(\d{1,15})\s*$/i, s);
}

// `TX-123`, `tx123` or a bare `123`.
export function parseTxnNo(s: string): number | null {
  return parseWith(/^\s*(?:tx-?)?(\d{1,15})\s*$/i, s);
}
