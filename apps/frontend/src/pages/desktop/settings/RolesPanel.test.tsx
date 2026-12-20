import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AccessEvent } from '@recycle-erp/shared';

// Markup only, no DOM; the API never answers.
vi.mock('../../../lib/auth', () => ({ useAuth: () => ({ user: null, setLanguage: vi.fn(), logout: vi.fn() }) }));
vi.mock('../../../lib/errorToast', () => ({ handleFetchError: vi.fn(), showErrorDialog: vi.fn(), showSuccessToast: vi.fn() }));
vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', { documentElement: { setAttribute: () => undefined } });

const { LangProvider, I18N, countKey } = await import('../../../lib/i18n');
const { ApiError } = await import('../../../lib/api');
const { ModeBanner, DiscardRoleEdits, nextPick } = await import('./RolesPanel');
const { roleSaveLines, refusalText, historyLine, signOutText, roleNameCopy, memberSaveRefusal } = await import('./accessText');
const zh = (await import('../../../lib/i18n.zh')).default;

const show = (el: JSX.Element) => renderToString(<LangProvider>{el}</LangProvider>).replace(/<!-- -->/g, '');
// The English table, filled in as useT() does.
const t = (key: string, vars?: Record<string, string | number>) => {
  let s = I18N.en![countKey(key, vars)] ?? key;
  for (const [k, v] of Object.entries(vars ?? {})) s = s.split('{' + k + '}').join(String(v));
  return s;
};
// The Chinese table, the same way.
const tz = (key: string, vars?: Record<string, string | number>) => {
  let s = zh[key] ?? key;
  for (const [k, v] of Object.entries(vars ?? {})) s = s.split('{' + k + '}').join(String(v));
  return s;
};
const refused = (status: number, error: string, code?: string) =>
  new ApiError(status, error, { path: '/api/roles', method: 'POST' }, { error, ...(code && { code }) });

describe('the mode banner', () => {
  it('says limits are only tested, and offers to turn them on', () => {
    const html = show(<ModeBanner mode="log" onTurnOn={() => undefined} onTurnOff={() => undefined} />);
    expect(html).toContain('Access limits are being tested. Nothing is refused yet.');
    expect(html).toContain('Turn on access limits');
    expect(html).not.toContain('Turn off access limits');
  });

  it('says when they are on, and offers to turn them off', () => {
    const html = show(<ModeBanner mode="enforce" onTurnOn={() => undefined} onTurnOff={() => undefined} />);
    expect(html).toContain('Access limits are on.');
    expect(html).toContain('Turn off access limits');
    expect(html).not.toContain('Nothing is refused yet');
  });

  it('confirms turning them on by saying what changes for whom', () => {
    const body = t('rolesTurnOnConfirmBody');
    expect(body).toMatch(/Managers keep every access/);
    expect(body).toMatch(/Purchasers and eBay operators keep exactly what they have today/);
    expect(body).toMatch(/nobody loses anything/);
  });
});

describe('the confirm on saving a role', () => {
  it('names the members and what they gain and lose, in tab names', () => {
    const lines = roleSaveLines(t, 'en-US', {
      members: ['Ann', 'Bob'], before: ['sellorders.view'], after: ['payments.view', 'rmb.view'],
      nameBefore: 'Accountant', nameAfter: 'Accountant',
    });
    expect(lines.join(' ')).not.toMatch(/\.view/);
    expect(lines[0]).toBe('Ann and Bob hold this role.');
    expect(lines).toContain('They gain: Accounting › Payments and Accounting › RMB Flow.');
    expect(lines).toContain('They lose: Sell orders › Orders.');
  });

  it('speaks of one member in the singular', () => {
    const lines = roleSaveLines(t, 'en-US', {
      members: ['Ann'], before: [], after: ['payments.view'], nameBefore: 'Accountant', nameAfter: 'Accountant',
    });
    expect(lines[0]).toBe('Ann holds this role.');
    expect(lines).toContain('They gain: Accounting › Payments.');
  });

  it('says when nobody is affected, and names a rename', () => {
    const lines = roleSaveLines(t, 'en-US', {
      members: [], before: [], after: ['payments.view'], nameBefore: 'Acct', nameAfter: 'Accountant',
    });
    expect(lines[0]).toBe('No member holds this role yet.');
    expect(lines).toContain('Renamed from Acct to Accountant.');
    expect(lines).toContain('It will give: Accounting › Payments.');
    expect(lines.join(' ')).not.toMatch(/They gain/);
  });
});

describe('a refused access change', () => {
  it('explains a write made before limits are on', () => {
    expect(refusalText(t, refused(409, 'Turn on access limits first', 'gate_not_enforced')))
      .toBe(t('accessErrNotEnforced'));
    expect(t('accessErrNotEnforced')).toMatch(/Turn on access limits first/);
  });

  it('explains why limits stay on', () => {
    const text = refusalText(t, refused(409, "Access limits can't be turned off while ...", 'custom_access_in_use'));
    expect(text).toBe(t('accessErrCustomInUse'));
    expect(text).toMatch(/custom role/);
  });

  it('names the role still held', () => {
    expect(refusalText(t, refused(409, 'Accountant is still held by Ann', 'role_in_use'), { roleName: 'Accountant' }))
      .toBe('Accountant still has members, archived ones included. Move them to another role first.');
  });

  it('explains losing the right to change access meanwhile', () => {
    expect(refusalText(t, refused(403, 'Forbidden'))).toBe(t('accessErrForbidden'));
  });

  it('explains the last manager', () => {
    expect(refusalText(t, refused(400, "Can't remove the last active manager"))).toBe(t('accessErrLastManager'));
  });

  it('explains a taken name', () => {
    expect(refusalText(t, refused(409, 'There is already a role called Accountant'))).toBe(t('accessErrNameTaken'));
  });

  it('passes any other reason through', () => {
    expect(refusalText(t, refused(400, 'name must be 1–40 characters'))).toBe('name must be 1–40 characters');
    expect(refusalText(t, new Error('offline'))).toBe('offline');
  });

  it('never shows a code', () => {
    for (const code of ['gate_not_enforced', 'custom_access_in_use', 'role_in_use']) {
      expect(refusalText(t, refused(409, 'x', code), { roleName: 'R' })).not.toContain(code);
    }
  });
});

describe('signing out everywhere', () => {
  it('says the password still works', () => {
    expect(signOutText(t, 'Ann', false)).toMatch(/password still works/);
    expect(signOutText(t, 'Ann', true)).toMatch(/password still works/);
  });

  it('tells a manager signing themself out that this browser goes too', () => {
    expect(signOutText(t, 'Ann', true)).toMatch(/this one included/);
    expect(signOutText(t, 'Ann', false)).not.toMatch(/this one included/);
    expect(signOutText(t, 'Ann', false)).toContain('Ann');
  });
});

describe('a line of history', () => {
  const event = (over: Partial<AccessEvent>): AccessEvent => ({
    id: 'e', at: '2026-12-17T10:00:00Z', actor: { id: 'm', name: 'Alex' }, kind: 'role_edited',
    roleId: 'r', roleName: 'Accountant', roleNameBefore: null, userId: null, before: null, after: null, ...over,
  });

  it('says what a role edit gave and took away', () => {
    expect(historyLine(t, 'en-US', event({ before: ['sellorders.view'], after: ['payments.view'] })))
      .toBe('Gave Accounting › Payments. Took away Sell orders › Orders.');
  });

  it('says where a member moved, and which extras went', () => {
    expect(historyLine(t, 'en-US', event({
      kind: 'member_role', roleNameBefore: 'Purchaser', roleName: 'Accountant', before: ['ebay.view'], after: [],
    }))).toBe('Moved from Purchaser to Accountant. Extras cleared: eBay.');
  });

  it('ignores a key this build does not know', () => {
    expect(historyLine(t, 'en-US', event({ kind: 'member_extras', before: [], after: ['payments.view', 'later.key'] })))
      .toBe('Extra given: Accounting › Payments.');
  });

  it('records a sign-out', () => {
    expect(historyLine(t, 'en-US', event({ kind: 'signed_out' }))).toBe('Signed out everywhere.');
  });
});

describe('a built-in role’s name', () => {
  const ebay = { id: 'ebay', name: 'eBay operator' };
  const manager = { id: 'manager', name: 'Manager' };

  it('is edited from the stored name, and unchanged is not a change', () => {
    const copy = roleNameCopy(t, ebay, 'eBay operator');
    expect(copy.dirty).toBe(false);
    expect(copy.title).toBe('Save eBay?');
    expect(roleSaveLines(t, 'en-US', { members: [], before: [], after: [], ...copy }).join(' ')).not.toMatch(/Renamed/);
  });

  it('titles the confirm in the reader’s language', () => {
    const copy = roleNameCopy(tz, manager, 'Manager');
    expect(copy.dirty).toBe(false);
    expect(copy.title).toBe('保存 经理？');
    expect(copy.nameAfter).toBe('经理');
  });

  it('names a rename from the label the reader knows', () => {
    const copy = roleNameCopy(tz, manager, ' Owners ');
    expect(copy.dirty).toBe(true);
    expect(copy.title).toBe('保存 Owners？');
    expect(roleSaveLines(tz, 'zh-CN', { members: [], before: [], after: [], ...copy })).toContain('从 经理 改名为 Owners。');
  });

  it('is not changed by typing a character and deleting it', () => {
    expect(roleNameCopy(t, ebay, 'eBay operatorx'.slice(0, -1)).dirty).toBe(false);
  });
});

describe('a member save refused half-way', () => {
  it('says the role change landed when only the extras were refused', () => {
    const text = memberSaveRefusal(t, refused(403, 'Forbidden'), 'role');
    expect(text).toMatch(/role change was saved/);
    expect(text).toMatch(/extra access was not/);
    expect(text).not.toMatch(/nothing was saved/);
  });

  it('says nothing was saved when the first call was refused', () => {
    expect(memberSaveRefusal(t, refused(403, 'Forbidden'), 'nothing')).toBe(t('accessErrForbidden'));
  });

  it('gives the reason for other refusals of the extras', () => {
    const text = memberSaveRefusal(t, refused(409, 'Turn on access limits first', 'gate_not_enforced'), 'role');
    expect(text).toMatch(/role change was saved/);
    expect(text).toContain(t('accessErrNotEnforced'));
  });

  it('says the other details landed when the role was not changed', () => {
    const text = memberSaveRefusal(t, refused(403, 'Forbidden'), 'details');
    expect(text).toMatch(/other changes were saved/);
    expect(text).not.toMatch(/role change/);
  });
});

describe('the confirm on gaining a tab', () => {
  it('says a holder with it as an extra gains nothing new', () => {
    const lines = roleSaveLines(t, 'en-US', {
      members: ['Ann'], before: [], after: ['payments.view'], nameBefore: 'A', nameAfter: 'A',
    });
    expect(lines).toContain(t('rolesSaveGainNote'));
    expect(t('rolesSaveGainNote')).toMatch(/extra/);
  });

  it('leaves the note out when nobody holds the role or nothing is gained', () => {
    expect(roleSaveLines(t, 'en-US', { members: [], before: [], after: ['payments.view'], nameBefore: 'A', nameAfter: 'A' }))
      .not.toContain(t('rolesSaveGainNote'));
    expect(roleSaveLines(t, 'en-US', { members: ['Ann'], before: ['payments.view'], after: [], nameBefore: 'A', nameAfter: 'A' }))
      .not.toContain(t('rolesSaveGainNote'));
  });
});

describe('picking another role with unsaved edits', () => {
  it('asks first, and moves at once when there is nothing to lose', () => {
    expect(nextPick('acct', 'ebay', true)).toEqual({ ask: 'ebay' });
    expect(nextPick('acct', 'ebay', false)).toEqual({ go: 'ebay' });
    expect(nextPick('acct', 'acct', true)).toEqual({ stay: true });
  });

  it('names the role whose edits would be lost', () => {
    const html = show(<DiscardRoleEdits role="Accountant" onKeep={() => undefined} onDiscard={() => undefined} />);
    expect(html).toContain('Discard your changes to Accountant?');
    expect(html).toContain('Keep editing');
    expect(html).toContain('Discard');
  });
});
