import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { GRANTABLE_ACCESS, type AccessKey } from '@recycle-erp/shared';

// Markup only, no DOM. LangProvider reads the user for its language.
vi.mock('../../../lib/auth', () => ({ useAuth: () => ({ user: null, setLanguage: vi.fn() }) }));
vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', { documentElement: { setAttribute: () => undefined } });

const { LangProvider } = await import('../../../lib/i18n');
const { AccessGrid, ACCESS_GROUPS, accessLabel, nextHeld } = await import('./AccessGrid');

const show = (el: JSX.Element) => renderToString(<LangProvider>{el}</LangProvider>).replace(/<!-- -->/g, '');
const count = (html: string, s: string) => html.split(s).length - 1;

// One row of the grid: from its label to the next row.
const rowOf = (html: string, label: string) => {
  const at = html.indexOf('>' + label + '<');
  expect(at, label).toBeGreaterThan(-1);
  const end = html.slice(at).search(/class="access-row( is-part)?"/);
  return end === -1 ? html.slice(at) : html.slice(at, at + end);
};

describe('the access grid', () => {
  it('lists the 21 grantable accesses and no admin one', () => {
    const keys = ACCESS_GROUPS.flatMap(g => g.rows.map(r => r.key));
    expect(keys).toHaveLength(21);
    expect([...keys].sort()).toEqual([...GRANTABLE_ACCESS].sort());
    const html = show(<AccessGrid held={[]} onChange={() => undefined} />);
    expect(count(html, 'type="checkbox"')).toBe(21);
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
    expect(count(html, 'Can work')).toBe(9);
    expect(count(html, 'View only')).toBe(12);
    expect(count(html, 'Shows costs and prices')).toBe(7);
    for (const label of ['Sell orders › Orders', 'Costs and prices', 'Inventory › Data', 'Accounting › Payments',
      'Accounting › RMB Flow', 'Activity', 'Sell orders › After-sales']) {
      expect(rowOf(html, label), label).toContain('Shows costs and prices');
    }
    for (const label of ['Inventory › Stock', 'Transfers']) expect(rowOf(html, label), label).not.toContain('Shows costs and prices');
    expect(rowOf(html, 'Transfers')).toContain('Can work');
    expect(rowOf(html, 'Market value')).toContain('Can work');
    expect(rowOf(html, 'Market value')).not.toContain('Shows costs and prices');
    expect(rowOf(html, 'Leads › Website')).toContain('View only');
    expect(rowOf(html, 'Leads › Website')).not.toContain('Shows costs and prices');
  });

  it('keeps costs under Stock: locked and off without it, gone when it goes', () => {
    const keys = ACCESS_GROUPS.flatMap(g => g.rows.map(r => r.key));
    expect(keys[keys.indexOf('inventory.view') + 1]).toBe('inventory_costs.view');
    const costs = (held: AccessKey[], fixed: AccessKey[] = []) =>
      rowOf(show(<AccessGrid held={held} fixed={fixed} onChange={() => undefined} />), 'Costs and prices');
    expect(costs(['inventory_costs.view'])).toMatch(/disabled=""/);
    expect(costs(['inventory_costs.view'])).not.toMatch(/checked=""/);
    expect(costs(['inventory.view'])).not.toMatch(/disabled=""|checked=""/);
    expect(costs([], ['inventory.view'])).not.toMatch(/disabled=""/);
    expect(costs(['inventory.view', 'inventory_costs.view'])).toMatch(/checked=""/);

    const both: AccessKey[] = ['inventory.view', 'inventory_costs.view'];
    expect(nextHeld(both, [], 'inventory.view', false)).toEqual([]);
    expect(nextHeld(['inventory.view'], [], 'inventory_costs.view', true)).toEqual(both);
    expect(nextHeld([], ['inventory.view'], 'inventory_costs.view', true)).toEqual(['inventory_costs.view']);
    const t = (k: string) => k;
    expect(accessLabel(t, 'inventory_costs.view')).toBe('nav_inventory › nav_inventory_stock › access_inventory_costs');
  });

  it('locks every switch when read only, and those its caller leaves locked', () => {
    expect(count(show(<AccessGrid held={['ebay.view']} readOnly />), 'disabled=""')).toBe(21);
    const some = show(<AccessGrid held={[]} onChange={() => undefined} editable={k => k === 'ebay.view'} />);
    expect(count(some, 'disabled=""')).toBe(20);
    expect(rowOf(some, 'eBay')).not.toMatch(/disabled=""/);
  });
});
