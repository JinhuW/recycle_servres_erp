import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Markup only, no DOM.
vi.mock('../../../lib/auth', () => ({ useAuth: () => ({ user: null, setLanguage: vi.fn() }) }));
vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', { documentElement: { setAttribute: () => undefined } });

const { LangProvider } = await import('../../../lib/i18n');
const { MemberAccessTab } = await import('./MemberAccessTab');

const show = (el: JSX.Element) => renderToString(<LangProvider>{el}</LangProvider>).replace(/<!-- -->/g, '');
const roles = [
  { id: 'manager', name: 'Manager', builtIn: true, locked: true, access: [], members: [] },
  { id: 'purchaser', name: 'Purchaser', builtIn: true, locked: false, access: [], members: [] },
  { id: 'acct', name: 'Accountant', builtIn: false, locked: false, access: [], members: [] },
];
const radios = (html: string) => [...html.matchAll(/<input type="radio"[^>]*>/g)].map(m => m[0]);
const tab = (answer: unknown, over: { self?: boolean; roleId?: string } = {}) => show(
  <MemberAccessTab
    memberName="Omar" roles={roles} mode="enforce" answer={answer as never}
    roleId={over.roleId ?? 'purchaser'} onRole={() => undefined} extras={[]} onExtras={() => undefined}
    self={over.self ?? false}
  />,
);
const switches = (html: string) => [...html.matchAll(/<input type="checkbox"[^>]*>/g)].map(m => m[0]);

describe('the role picker on a member’s Access tab', () => {
  it('waits for the member’s access before a role can be picked', () => {
    const before = radios(tab(null));
    expect(before).toHaveLength(3);
    for (const r of before) expect(r).toMatch(/disabled=""/);
  });

  it('can be used once it has loaded', () => {
    const after = radios(tab({ roleId: 'purchaser', roleAccess: [], extras: [], history: [] }));
    for (const r of after) expect(r).not.toMatch(/disabled=""/);
  });
});

describe('a manager moving themself off Manager', () => {
  const managerNow = { roleId: 'manager', roleAccess: [], extras: [], history: [] };

  it('can’t give themself extras in the same save, and is told why', () => {
    const html = tab(managerNow, { self: true, roleId: 'purchaser' });
    const all = switches(html);
    expect(all).toHaveLength(21);
    for (const s of all) expect(s).toMatch(/disabled=""/);
    expect(html).toContain('You are moving yourself off Manager');
  });

  it('leaves another member’s extras alone', () => {
    const html = tab(managerNow, { self: false, roleId: 'purchaser' });
    expect(switches(html).some(s => !/disabled=""/.test(s))).toBe(true);
    expect(html).not.toContain('You are moving yourself off Manager');
  });
});
