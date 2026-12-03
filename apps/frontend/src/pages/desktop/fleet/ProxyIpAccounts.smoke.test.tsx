import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { FleetIpUsage } from '@recycle-erp/shared';

// The accounts a Proxies row unfolds into, rendered without a DOM; `t` returns
// its key. Every IP and account here is made up.
vi.mock('../../../lib/fleet', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/fleet')>('../../../lib/fleet');
  const never = () => new Promise(() => undefined);
  return { ...actual, fleetApi: Object.fromEntries(Object.keys(actual.fleetApi).map(k => [k, vi.fn(never)])) };
});
vi.mock('../../../lib/errorToast', () => ({ handleFetchError: vi.fn(), showSuccessToast: vi.fn(), showWarnToast: vi.fn() }));

const { IpAccounts } = await import('./ProxyIpAccounts');

const NOW = Date.parse('2026-12-03T15:00:00Z');
const at = '2026-12-03T14:00:00Z';
const USED_UP: FleetIpUsage = {
  ip: '198.51.100.1', city: 'Ashburn', region: 'Virginia', country: 'US', org: 'AS64500',
  ports: [{ exit: 'http://isp.example.net:10001', source: 'erp', proxy_id: 1, label: 'Decodo NY 1' }],
  used: 3, reserved: [], limit: 3, used_up: true, reset_at: null, reset_by: null,
  accounts: [
    { account_no: 31, uid: '61531', proxy_url: 'http://isp.example.net:10001', first_seen_at: at, last_seen_at: at, before_reset: false, on_now: true },
    { account_no: 33, uid: '61533', proxy_url: null, first_seen_at: at, last_seen_at: at, before_reset: false, on_now: false },
  ],
};
const REUSED: FleetIpUsage = {
  ...USED_UP, used: 2, used_up: false, reserved: [40], reset_at: at, reset_by: 'Alex',
  accounts: [{ ...USED_UP.accounts[0]!, account_no: 41, before_reset: true, on_now: false }],
};

describe('IpAccounts', () => {
  it('lists the waiting slots first, then each account, marking who is on it now and who is before the reset', () => {
    const html = renderToString(<IpAccounts usage={REUSED} now={NOW} />);
    expect(html.indexOf('fleetIpWaiting')).toBeLessThan(html.indexOf('fleetIpBeforeReset'));
    const used = renderToString(<IpAccounts usage={USED_UP} now={NOW} />);
    expect(used).toContain('fleetIpOnNow');
    expect(used).toContain('61533');
    expect(used).toContain('isp.example.net:10001');
  });
});
