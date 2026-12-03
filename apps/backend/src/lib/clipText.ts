/**
 * `s` cut to at most `max` UTF-16 units without splitting a surrogate pair.
 * A cut through a pair leaves a lone surrogate, which Postgres refuses in
 * jsonb and which reads as U+FFFD anywhere else.
 */
export function clipText(s: string, max: number): string {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
