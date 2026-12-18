import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { builtInAccess, type AccessKey } from '@recycle-erp/shared';
import type { User } from '../../lib/types';

// Rendered without a language provider, so `t` returns its key.
const viewer = vi.hoisted(() => ({ user: null as User | null }));
vi.mock('../../lib/tweaks', () => ({ useEffectiveUser: () => viewer.user }));
vi.mock('../../lib/api', () => ({ api: { get: vi.fn(() => new Promise(() => undefined)) } }));
vi.mock('./settings/McpToolReference', () => ({ McpToolReference: () => null }));
vi.stubGlobal('window', { location: { origin: 'http://erp.test' }, addEventListener: () => undefined, removeEventListener: () => undefined });

const { DesktopSettingsConnectors } = await import('./DesktopSettingsConnectors');

const base: User = { id: 'u1', email: 'a@x.io', name: 'Diego', initials: 'D', role: 'purchaser', team: null, language: 'en' };
const holding = (...access: AccessKey[]): User => ({ ...base, access, viewAccess: access, roleId: 'r', roleName: 'Custom' });
const render = (user: User) => { viewer.user = user; return renderToString(<DesktopSettingsConnectors />); };

describe('Settings ▸ Connectors for someone who is not a Manager', () => {
  it('promises market prices to a member who holds Market value', () => {
    const html = render(holding(...builtInAccess('purchaser')));
    expect(html).toContain('connectorsMcpStep4ReadOnly');
    expect(html).toContain('connectorsReadOnlyNote');
    expect(html).not.toContain('connectorsNoToolsNote');
  });

  it('says a connector gets nothing when the role holds no Market value', () => {
    for (const user of [holding('payments.view', 'rmb.view'), holding()]) {
      const html = render(user);
      expect(html).toContain('connectorsMcpStep4NoTools');
      expect(html).toContain('connectorsNoToolsNote');
      expect(html).not.toContain('connectorsMcpStep4ReadOnly');
      expect(html).not.toContain('connectorsReadOnlyNote');
    }
  });
});
