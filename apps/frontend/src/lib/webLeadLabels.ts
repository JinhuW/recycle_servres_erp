// The recycleservers.com quote form sends its choices as short codes
// (`wipe`, `within-30`). The site's form owns the list and may add codes
// before this page knows them, so an unknown code still reads as words.

export type QuoteField = 'customer_type' | 'condition' | 'data_handling' | 'pickup_method' | 'timeline';

type Translate = (key: string, vars?: Record<string, string | number>) => string;

const KNOWN: Record<QuoteField, readonly string[]> = {
  customer_type: ['business', 'individual'],
  condition: ['working', 'mixed', 'not-working', 'unknown'],
  data_handling: ['wipe', 'shred', 'none', 'certificate'],
  pickup_method: ['pickup', 'dropoff', 'ship'],
  timeline: ['asap', 'flexible'],
};

/** A quote-form code as the words a manager reads; null for an empty answer. */
export function quoteValueLabel(t: Translate, field: QuoteField, raw: string | null | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  const code = v.toLowerCase();
  if (KNOWN[field].includes(code)) return t(`webSubQ_${field}_${code.replace(/-/g, '_')}`);
  const within = /^within[-_ ](\d+)$/.exec(code);
  if (within) return t('webSubQ_withinDays', { n: Number(within[1]) });
  const words = v.replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
