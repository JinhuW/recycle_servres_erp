import { describe, expect, it } from 'vitest';
import { anthropicPrice } from '../src/ai/providers/anthropic';

// The ids Anthropic's price list names, less the retired ones. A model added
// there and not here is charged the top rate by the cost cap: keep the two
// lists in step.
const LISTED: Record<string, [number, number]> = {
  'claude-fable-5-2': [8, 40], 'claude-mythos-5-2': [8, 40],
  'claude-fable-5-1': [10, 50], 'claude-mythos-5-1': [10, 50],
  'claude-fable-5': [10, 50], 'claude-mythos-5': [10, 50],
  'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25],
  'claude-opus-4-7': [5, 25], 'claude-opus-4-6': [5, 25], 'claude-opus-4-5': [5, 25],
  'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10],
  'claude-sonnet-4-6': [3, 15], 'claude-sonnet-4-5': [3, 15],
  'claude-haiku-5-5': [0.1, 0.5], 'claude-haiku-4-5': [1, 5],
};

describe('Anthropic prices for the cost cap', () => {
  it.each(Object.entries(LISTED))('%s has its listed price', (id, price) => {
    expect(anthropicPrice(id)).toEqual(price);
  });
  it('prices a dated snapshot as its model', () => {
    expect(anthropicPrice('claude-sonnet-4-5-20250929')).toEqual([3, 15]);
    expect(anthropicPrice('claude-opus-4-5-20251101')).toEqual([5, 25]);
  });
  it('has no price for a model it has never heard of', () => {
    expect(anthropicPrice('claude-future-9')).toBeUndefined();
  });
});
