import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { GRANTABLE_ACCESS, type AccessKey } from '@recycle-erp/shared';

// Markup only, no DOM. LangProvider reads the user for its language.
vi.mock('../../../lib/auth', () => ({ useAuth: () => ({ user: null, setLanguage: vi.fn() }) }));
vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', { documentElement: { setAttribute: () => undefined } });

const { LangProvider } = await import('../../../lib/i18n');
const { AccessGrid, ACCESS_GROUPS, nextHeld } = await import('./AccessGrid');

const show = (el: JSX.Element) => renderToString(<LangProvider>{el}</LangProvider>).replace(/<!-- -->/g, '');
const count = (html: string, s: string) => html.split(s).length - 1;

// One row of the grid: from its label to the next row.
const rowOf = (html: string, label: string) => {
  const at = html.indexOf('>' + label + '<');
  expect(at, label).toBeGreaterThan(-1);
  const end = html.indexOf('class="access-row"', at);
  return html.slice(at, end === -1 ? undefined : end);
};

describe('the access grid', () => {
  it('lists the 20 grantable accesses and no admin one', () => {
    const keys = ACCESS_GROUPS.flatMap(g => g.rows.map(r => r.key));
    expect(keys).toHaveLength(20);
    expect([...keys].sort()).toEqual([...GRANTABLE_ACCESS].sort());
    const html = show(<AccessGrid held={[]} onChange={() => undefined} />);
    expect(count(html, 'type="checkbox"')).toBe(20);
    expect(html).not.toContain('Manage roles and access');
    expect(html).not.toContain('Workspace settings');
    expect(html).not.toContain('Fleet control');
  });

  it('groups them as the sidebar does', () => {
    expect(ACCESS_GROUPS.map(g => g.tKey)).toEqual(['workspace', 'nav_group_oversight']);
    const html = show(<AccessGrid held={[]} onChange={() => undefined} />);
    expect(html).toContain('Accounting › Payments');
    expect(html).toContain('Leads › Reddit');
    expect(html).toContain('Monitors › Reddit');
  });

  it('keeps a fixed one on and locked, labelled as the role’s', () => {
    const html = show(<AccessGrid held={[]} fixed={['payments.view']} onChange={() => undefined} />);
    const row = rowOf(html, 'Accounting › Payments');
    expect(row).toContain('From role');
    expect(row).toMatch(/checked=""/);
    expect(row).toMatch(/disabled=""/);
    expect(count(html, 'From role')).toBe(1);
    expect(rowOf(html, 'Sell orders › Orders')).not.toMatch(/disabled=""/);
  });

  it('never turns a fixed one off, and changes only the one asked', () => {
    const fixed: AccessKey[] = ['payments.view'];
    expect(nextHeld([], fixed, 'payments.view', false)).toEqual([]);
    expect(nextHeld(['rmb.view'], fixed, 'payments.view', true)).toEqual(['rmb.view']);
    expect(nextHeld(['rmb.view'], fixed, 'sellorders.view', true)).toEqual(['sellorders.view', 'rmb.view']);
    expect(nextHeld(['rmb.view', 'sellorders.view'], fixed, 'rmb.view', false)).toEqual(['sellorders.view']);
  });

  it('says what each gives, and which view-only tabs show money', () => {
    const html = show(<AccessGrid held={[]} onChange={() => undefined} />);
    expect(count(html, 'Can work')).toBe(8);
    expect(count(html, 'View only')).toBe(12);
    expect(count(html, 'Shows costs and prices')).toBe(8);
    for (const label of ['Sell orders › Orders', 'Inventory › Stock', 'Inventory › Data', 'Transfers', 'Accounting › Payments',
      'Accounting › RMB Flow', 'Activity', 'Sell orders › After-sales']) {
      expect(rowOf(html, label), label).toContain('Shows costs and prices');
    }
    expect(rowOf(html, 'Market value')).toContain('Can work');
    expect(rowOf(html, 'Market value')).not.toContain('Shows costs and prices');
    expect(rowOf(html, 'Leads › Website')).toContain('View only');
    expect(rowOf(html, 'Leads › Website')).not.toContain('Shows costs and prices');
  });

  it('locks every switch when read only, and those its caller leaves locked', () => {
    expect(count(show(<AccessGrid held={['ebay.view']} readOnly />), 'disabled=""')).toBe(20);
    const some = show(<AccessGrid held={[]} onChange={() => undefined} editable={k => k === 'ebay.view'} />);
    expect(count(some, 'disabled=""')).toBe(19);
    expect(rowOf(some, 'eBay')).not.toMatch(/disabled=""/);
  });
});
