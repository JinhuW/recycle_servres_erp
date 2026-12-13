import { describe, it, expect } from 'vitest';
import { foundQty } from './foundStock';

describe('foundQty', () => {
  it('reads a whole number of at least 1', () => {
    expect(foundQty('3')).toBe(3);
    expect(foundQty(' 13 ')).toBe(13);
  });
  it('leaves an empty or unusable field empty rather than snapping it', () => {
    expect(foundQty('')).toBeNull();
    expect(foundQty('0')).toBeNull();
    expect(foundQty('1.5')).toBeNull();
    expect(foundQty('-2')).toBeNull();
    expect(foundQty('100001')).toBeNull();
  });
});
