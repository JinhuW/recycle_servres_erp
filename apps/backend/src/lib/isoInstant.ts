import { isIsoDate } from '@recycle-erp/shared';

// A date or date-time in ISO 8601 form: 2026-12-01, 2026-12-01T08:00,
// 2026-12-01T08:00:00.123Z, 2026-12-01 08:00:00-07:00. Postgres's timestamptz
// input takes far more ("yesterday", "now", other orders), and a value it
// can't read is a 500, so a route casting a caller's string checks it here.
// Postgres takes UTC offsets up to 15:59 either way.
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:Z|[+-](?:0\d|1[0-5])(?::?[0-5]\d)?)?$/i;

export function isIsoInstant(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const date = s.slice(0, 10);
  if (!isIsoDate(date)) return false;
  if (s.length === 10) return true;
  return (s[10] === 'T' || s[10] === 't' || s[10] === ' ') && TIME_RE.test(s.slice(11));
}
