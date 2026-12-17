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
const { ModeBanner } = await import('./RolesPanel');
const { roleSaveLines, refusalText, historyLine, signOutText } = await import('./accessText');

const show = (el: JSX.Element) => renderToString(<LangProvider>{el}</LangProvider>).replace(/<!-- -->/g, '');
// The English table, filled in as useT() does.
const t = (key: string, vars?: Record<string, string | number>) => {
  let s = I18N.en![countKey(key, vars)] ?? key;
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
    expect(lines).toContain('They lose: Sell orders.');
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
      .toBe('Gave Accounting › Payments. Took away Sell orders.');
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
