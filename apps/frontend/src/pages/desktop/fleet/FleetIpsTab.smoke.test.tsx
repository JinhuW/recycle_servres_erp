import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { FleetIpUsage } from '@recycle-erp/shared';

// The IPs tab's table rendered without a DOM; `t` returns its key. Every IP,
// port and account here is made up.
vi.mock('../../../lib/fleet', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/fleet')>('../../../lib/fleet');
  const never = () => new Promise(() => undefined);
  return { ...actual, fleetApi: Object.fromEntries(Object.keys(actual.fleetApi).map(k => [k, vi.fn(never)])) };
});
vi.mock('../../../lib/errorToast', () => ({ handleFetchError: vi.fn(), showSuccessToast: vi.fn(), showWarnToast: vi.fn() }));

const { IpsTable, IpAccounts } = await import('./FleetIpsTab');
const { ipMatches, ipStatus } = await import('./proxyRules');

const NOW = Date.parse('2026-12-03T15:00:00Z');
const at = '2026-12-03T14:00:00Z';
const USED_UP: FleetIpUsage = {
  ip: '198.51.100.1', city: 'Ashburn', region: 'Virginia', country: 'US', org: 'AS64500',
  ports: [{ exit: 'http://isp.example.net:10001', source: 'erp', proxy_id: 1, label: 'Decodo NY 1' }],
  used: 3, reserved: [], limit: 3, used_up: true, reset_at: null, reset_by: null,
  accounts: [
    { account_no: 31, uid: '61531', proxy_url: 'http://isp.example.net:10001', first_seen_at: at, last_seen_at: at, before_reset: false, on_now: true },
    { account_no: 32, uid: '61532', proxy_url: 'http://isp.example.net:10001', first_seen_at: at, last_seen_at: at, before_reset: false, on_now: false },
    { account_no: 33, uid: '61533', proxy_url: null, first_seen_at: at, last_seen_at: at, before_reset: false, on_now: false },
  ],
};
const NEAR: FleetIpUsage = {
  ...USED_UP, ip: '198.51.100.2', ports: [], used: 2, used_up: false, reserved: [40], reset_at: at, reset_by: 'Alex',
  accounts: [{ ...USED_UP.accounts[0]!, account_no: 41, before_reset: true, on_now: false }],
};
const OK: FleetIpUsage = { ...USED_UP, ip: '203.0.113.9', used: 0, used_up: false, accounts: [], ports: [] };
const filter = { status: 'all' as const, q: '' };
const noop = () => undefined;

describe('ipStatus', () => {
  it('is used up at the limit, one left just under it, and ok otherwise or with the limit off', () => {
    expect([USED_UP, NEAR, OK].map(ipStatus)).toEqual(['usedUp', 'near', 'ok']);
    expect(ipStatus({ used: 9, limit: 0, used_up: false })).toBe('ok');
    expect(ipStatus({ used: 0, limit: 1, used_up: false })).toBe('ok');
  });

  it('matches the search box on IP, place, port, account and uid', () => {
    expect(ipMatches(USED_UP, 'ashburn')).toBe(true);
    expect(ipMatches(USED_UP, 'decodo #32')).toBe(true);
    expect(ipMatches(USED_UP, '61533')).toBe(true);
    expect(ipMatches(NEAR, '#40')).toBe(true);
    expect(ipMatches(OK, '#31')).toBe(false);
  });
});

describe('IpsTable', () => {
  it('shows each IP\'s count against the limit, its status and a hover for each filter', () => {
    const html = renderToString(<IpsTable ips={[USED_UP, NEAR, OK]} filter={filter} onFilter={noop} onReuse={noop} now={NOW} />);
    for (const k of ['All', 'UsedUp', 'Near', 'Ok']) expect(html).toContain(`title="fleetIpHint${k}"`);
    expect(html).toContain('198.51.100.1');
    expect(html).toContain('Decodo NY 1');
    expect(html).toContain('fleet-ip-meter is-usedUp');
    expect(html).toContain('fleetIpReserved');
    expect(html).toContain('fleetIpResetBy');
    expect(html).toContain('fleetIpNeverReset');
    // Mark reusable on the two with accounts, none on the empty one.
    expect(html.match(/fleetIpReusable</g)).toHaveLength(2);
  });

  it('filters by status, and offers no Mark reusable on a mirror', () => {
    const near = renderToString(<IpsTable ips={[USED_UP, NEAR]} filter={{ ...filter, status: 'near' }} onFilter={noop} now={NOW} />);
    expect(near).toContain('198.51.100.2');
    expect(near).not.toContain('198.51.100.1');
    expect(near).not.toContain('fleetIpReusable<');
    expect(renderToString(<IpsTable ips={[]} filter={filter} onFilter={noop} now={NOW} />)).toContain('fleetIpsNone');
  });

  it('unfolds into the accounts, waiting slots first, with who is on it now and who is before the reset', () => {
    const html = renderToString(<IpAccounts usage={NEAR} now={NOW} />);
    expect(html.indexOf('fleetIpWaiting')).toBeLessThan(html.indexOf('fleetIpBeforeReset'));
    expect(renderToString(<IpAccounts usage={USED_UP} now={NOW} />)).toContain('fleetIpOnNow');
  });
});
