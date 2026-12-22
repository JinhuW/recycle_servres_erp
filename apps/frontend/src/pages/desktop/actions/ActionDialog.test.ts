import { describe, it, expect } from 'vitest';
import type { ActionLinkTarget, ActionLinkType } from '@recycle-erp/shared';
import { searchAllTargets } from './ActionDialog';

describe('the link picker searching every record type', () => {
  it('asks each type the viewer can link and lists what each found', async () => {
    const asked: string[] = [];
    const search = async (type: ActionLinkType, q: string) => {
      asked.push(`${type}:${q}`);
      return { items: [{ type, id: type.toUpperCase() + '-1', label: type, status: 'open' } as ActionLinkTarget] };
    };
    const found = await searchAllTargets(['po', 'so', 'client'], '12', search);
    expect(asked).toEqual(['po:12', 'so:12', 'client:12']);
    expect(found.map(f => f.type)).toEqual(['po', 'so', 'client']);
  });
});
