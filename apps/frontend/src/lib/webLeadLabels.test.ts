import { describe, expect, it } from 'vitest';
import { quoteValueLabel } from './webLeadLabels';

const t = (key: string, vars?: Record<string, string | number>) => (vars ? `${key}:${JSON.stringify(vars)}` : key);

describe('quoteValueLabel', () => {
  it('names the codes the quote form sends', () => {
    expect(quoteValueLabel(t, 'data_handling', 'wipe')).toBe('webSubQ_data_handling_wipe');
    expect(quoteValueLabel(t, 'condition', 'not-working')).toBe('webSubQ_condition_not_working');
    expect(quoteValueLabel(t, 'customer_type', 'Business')).toBe('webSubQ_customer_type_business');
  });
  it('reads any "within-N" timeline as days', () => {
    expect(quoteValueLabel(t, 'timeline', 'within-30')).toBe('webSubQ_withinDays:{"n":30}');
    expect(quoteValueLabel(t, 'timeline', 'within_7')).toBe('webSubQ_withinDays:{"n":7}');
  });
  it('turns a code it does not know into words', () => {
    expect(quoteValueLabel(t, 'pickup_method', 'white-glove_pickup')).toBe('White glove pickup');
  });
  it('shows nothing for an empty answer', () => {
    expect(quoteValueLabel(t, 'timeline', null)).toBeNull();
    expect(quoteValueLabel(t, 'timeline', '  ')).toBeNull();
  });
});
