import { describe, it, expect } from 'vitest';
import { ACTIVITY_KIND_MAP } from '@recycle-erp/shared';
import { I18N } from '../../lib/i18n';
import zh from '../../lib/i18n.zh';
import { fieldName, kindLabel } from './DesktopActivity';

const en = (key: string, vars?: Record<string, string | number>) => {
  let s = I18N.en?.[key] ?? key;
  if (vars) for (const k of Object.keys(vars)) s = s.split('{' + k + '}').join(String(vars[k]));
  return s;
};

describe('Activity words', () => {
  // The kinds are looked up by building the key, which the literal-t()
  // coverage test cannot see.
  it('names every change kind a ledger writes, in English and Chinese', () => {
    for (const kinds of Object.values(ACTIVITY_KIND_MAP)) {
      for (const kind of Object.keys(kinds)) {
        expect(I18N.en?.['acKind_' + kind], kind).toBeTruthy();
        expect(zh['acKind_' + kind], kind).toBeTruthy();
      }
    }
  });

  it('reads a kind as words, never as its snake_case', () => {
    expect(kindLabel('manager_changed', en)).toBe('Manager changed');
    expect(kindLabel('some_new_kind', en)).toBe('Some new kind');
  });

  it('names a field in the reader language, and falls back to the English label', () => {
    expect(fieldName('total_cost', en)).toBe('Goods total');
    expect(fieldName('total_cost', k => zh[k] ?? k)).toBe('货款合计');
    expect(fieldName('not_a_column', en)).toBe('not_a_column');
  });
});
