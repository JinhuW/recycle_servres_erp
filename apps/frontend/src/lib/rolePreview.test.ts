import { beforeEach, describe, expect, it, vi } from 'vitest';
import { builtInAccess } from '@recycle-erp/shared';
import type { User } from './types';

const { guard } = vi.hoisted(() => ({
  guard: {
    confirmDiscard: vi.fn(async () => true),
    withConfirmedUnload: vi.fn(async (run: () => void | Promise<void>) => { await run(); }),
  },
}));
vi.mock('./unsavedGuard', () => guard);
const reload = vi.fn();
vi.stubGlobal('window', { location: { reload } });

const { effectiveUser, previewChoices, switchPreview } = await import('./rolePreview');

const manager: User = {
  id: 'u1', email: 'a@x.io', name: 'Alex', initials: 'A', role: 'manager', team: null, language: 'en', ebayAccess: false,
};
const acc = { id: 'acc', name: 'Accountant' };

describe('effectiveUser', () => {
  it('is the user as signed in when nothing is previewed, and on a backend that sends no preview', () => {
    expect(effectiveUser(null)).toBeNull();
    expect(effectiveUser(manager)).toBe(manager);
    const off = { ...manager, preview: null };
    expect(effectiveUser(off)).toBe(off);
  });

  it('takes the previewed role\'s type, as the backend does', () => {
    const as = (id: string, viewAccess: User['viewAccess']) =>
      effectiveUser({ ...manager, preview: { id, name: id }, viewAccess });
    expect(as('purchaser', builtInAccess('purchaser'))).toMatchObject({ role: 'purchaser', ebayAccess: false, previewing: true });
    expect(as('ebay', builtInAccess('ebay'))).toMatchObject({ role: 'ebay', ebayAccess: false, previewing: true });
    expect(as('acc', ['payments.view'])).toMatchObject({ role: 'purchaser', ebayAccess: false });
    // A custom role with the eBay desk opens it as a purchaser given it does.
    expect(as('acc', ['ebay.view'])).toMatchObject({ role: 'purchaser', ebayAccess: true });
  });
});

describe('previewChoices', () => {
  it('offers every role but Manager', () => {
    const roles = [{ id: 'manager', name: 'Manager' }, { id: 'purchaser', name: 'Purchaser' }, acc];
    expect(previewChoices(roles, null).map(r => r.id)).toEqual(['purchaser', 'acc']);
  });

  it('without the list, which a preview is refused, still offers the built-in roles and the current one', () => {
    expect(previewChoices(null, null).map(r => r.id)).toEqual(['purchaser', 'ebay']);
    expect(previewChoices(null, acc)).toContainEqual(acc);
    expect(previewChoices(null, { id: 'ebay', name: 'Desk' })).toEqual([
      { id: 'purchaser', name: 'Purchaser' }, { id: 'ebay', name: 'Desk' }]);
  });
});

describe('switchPreview', () => {
  beforeEach(() => { reload.mockReset(); guard.confirmDiscard.mockResolvedValue(true); });

  it('loads the app afresh, once the change is saved', async () => {
    const save = vi.fn(async () => { expect(reload).not.toHaveBeenCalled(); });
    await switchPreview(null, save);
    expect(save).toHaveBeenCalledWith('tweaks.previewRole', null);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('stays put when the save fails, and says so', async () => {
    await expect(switchPreview('acc', async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    expect(reload).not.toHaveBeenCalled();
  });

  it('asks before dropping unsaved edits', async () => {
    guard.confirmDiscard.mockResolvedValue(false);
    const save = vi.fn(async () => {});
    await switchPreview('acc', save);
    expect(save).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});
