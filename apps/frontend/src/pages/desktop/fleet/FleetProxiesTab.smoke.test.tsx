import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { FleetIpUsage, FleetProxyHealth } from '@recycle-erp/shared';

// The Proxies tab's table renders its rows to markup without a DOM; with no
// language provider `t` returns its key. The fetchers are swapped out so the
// module graph never reaches lib/api.ts.
vi.mock('../../../lib/fleet', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/fleet')>('../../../lib/fleet');
  const never = () => new Promise(() => undefined);
  return { ...actual, fleetApi: Object.fromEntries(Object.keys(actual.fleetApi).map(k => [k, vi.fn(never)])) };
});
vi.mock('../../../lib/facebookPool', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/facebookPool')>('../../../lib/facebookPool');
  const never = () => new Promise(() => undefined);
  return { ...actual, poolApi: Object.fromEntries(Object.keys(actual.poolApi).map(k => [k, vi.fn(never)])) };
});
vi.mock('../../../lib/errorToast', () => ({ handleFetchError: vi.fn(), showSuccessToast: vi.fn(), showWarnToast: vi.fn() }));

const { PROXIES } = await import('./fixtures');
const { ProxiesHealthTable, proxyMatches } = await import('./FleetProxiesTab');

const NOW = Date.parse('2026-10-27T15:00:00Z');
const at = '2026-10-27T14:58:00Z';
const empty = Array.from({ length: 48 }, () => null);
const UP: FleetProxyHealth = {
  exit: 'http://isp.example.net:10001', source: 'erp', proxy_id: 1, label: 'Decodo NY 1', host: 'isp.example.net', port: 10001,
  slots: [{ account_no: 12, pool_status: 'fleet', parked: false, leased: true, timezone: 'America/New_York', held_exit_ip: null }], workers: [], state: 'up',
  last: { at, ok: true, latency_ms: 640, exit_ip: '203.0.113.9', city: 'Ashburn', region: 'Virginia', country: 'US', org: 'AS64500', timezone: 'America/New_York', error: null },
  load_ip: '203.0.113.9', exit_load: 1, ip_used: 1, ip_used_up: false,
  exit_change: null, previous_ip: '198.51.100.4', uptime: 0.979, checks: 288, buckets: [...empty.slice(1), 'up'],
};
const DOWN: FleetProxyHealth = {
  exit: 'http://isp.example.com:10003', source: 'coordinator', proxy_id: null, label: null, host: 'isp.example.com', port: 10003,
  slots: [], workers: ['homelab-1', 'wc-1'], state: 'down',
  last: { at, ok: false, latency_ms: 8000, exit_ip: null, city: null, region: null, country: null, org: null, timezone: null, error: 'Timed out' },
  load_ip: null, exit_load: 0, ip_used: 0, ip_used_up: false,
  exit_change: null, previous_ip: null, uptime: 0, checks: 4, buckets: [...empty.slice(2), 'down', 'down'],
};
const UNCHECKED: FleetProxyHealth = { ...UP, proxy_id: 2, label: 'Decodo NY 2', exit: 'NY 2', port: 10002, slots: [], state: 'unchecked', last: null, previous_ip: null, uptime: null, checks: 0, buckets: empty };
const USAGE: FleetIpUsage = {
  ip: '203.0.113.9', city: 'Ashburn', region: 'Virginia', country: 'US', org: 'AS64500',
  ports: [{ exit: UP.exit, source: 'erp', proxy_id: 1, label: 'Decodo NY 1' }],
  used: 3, reserved: [], limit: 3, used_up: true, reset_at: null, reset_by: null,
  accounts: [{ account_no: 12, uid: '61512', proxy_url: UP.exit, first_seen_at: at, last_seen_at: at, before_reset: false, on_now: true }],
};
const filter = { state: 'all' as const, source: '' as const, q: '' };
const noop = () => undefined;

describe('Proxies tab', () => {
  it('lists every port, down first, with its health, exit, day and users', () => {
    const html = renderToString(<ProxiesHealthTable rows={[UP, DOWN, UNCHECKED]} marks={null} filter={filter} onFilter={noop} busy={null} onCheck={noop} now={NOW} />);
    expect(html.indexOf('isp.example.com:10003')).toBeLessThan(html.indexOf('isp.example.net:10001'));
    expect(html).toContain('fleetProxyDown');
    expect(html).toContain('Timed out');
    expect(html).toContain('640 ms');
    expect(html).toContain('203.0.113.9');
    expect(html).toContain('fleetProxyIpChanged');
    expect(html).toContain('fleetProxyUptime');
    expect(html).toContain('is-up');
    expect(html).toContain('homelab-1');
    expect(html).toContain('fleetAccountN');
    expect(html).toContain('fleetProxyNobody');
    expect(html).toContain('fleetProxyCheckOneHomelab');
  });

  it('has three filters, each saying on hover what it means, and puts a slow port under Working', () => {
    const html = renderToString(<ProxiesHealthTable rows={[UP, DOWN, UNCHECKED]} marks={null} filter={filter} onFilter={noop} busy={null} now={NOW} />);
    for (const k of ['All', 'Working', 'Down']) expect(html).toContain(`title="fleetProxyHint${k}"`);
    for (const k of ['Up', 'Degraded', 'Unchecked', 'Exhausted', 'IpUsedUp']) expect(html).not.toContain(`title="fleetProxyHint${k}"`);
    const slow = { ...UP, state: 'degraded' as const };
    const working = renderToString(<ProxiesHealthTable rows={[slow, DOWN, UNCHECKED]} marks={null} filter={{ ...filter, state: 'working' }} onFilter={noop} busy={null} now={NOW} />);
    expect(working).toContain('Decodo NY 1');
    expect(working).toContain('fleetProxyDegradedSlow');
    expect(working).not.toContain('Decodo NY 2');          // unchecked: only under All
    expect(working).not.toContain('isp.example.com:10003');
  });

  it("labels a port whose IP is used up Rotate IP, first in the table, and shows the IP's count as a fold", () => {
    const editing = { proxies: PROXIES, limit: 2, ipLimit: 3, ips: [USAGE] };
    const html = renderToString(<ProxiesHealthTable rows={[DOWN, { ...UP, ip_used: 3, ip_used_up: true }]} marks={null} filter={filter} onFilter={noop} busy={null} editing={editing} now={NOW} />);
    expect(html).toContain('fleetProxyRotateIp');
    expect(html).toContain('title="fleetProxyRotateUsedUpHint"');
    expect(html.indexOf('isp.example.net:10001')).toBeLessThan(html.indexOf('isp.example.com:10003'));
    expect(html).toContain('fleetIpUsedOf');
    expect(html).toContain('fleet-ip-toggle is-out');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('href="#/fleet/ips"');
    const room = renderToString(<ProxiesHealthTable rows={[UP]} marks={null} filter={filter} onFilter={noop} busy={null}
      editing={{ ...editing, ips: [{ ...USAGE, used: 1, used_up: false }] }} now={NOW} />);
    expect(room).not.toContain('fleetProxyRotateIp');
    expect(room).toContain('fleetIpUsedOf');
    // The limit off, or no IP read: no count.
    expect(renderToString(<ProxiesHealthTable rows={[UP]} marks={null} filter={filter} onFilter={noop} busy={null} editing={{ ...editing, ipLimit: 0 }} now={NOW} />))
      .not.toContain('fleetIpUsedOf');
    expect(renderToString(<ProxiesHealthTable rows={[UP]} marks={null} filter={filter} onFilter={noop} busy={null} editing={{ ...editing, ips: null }} now={NOW} />))
      .not.toContain('fleetIpUsedOf');
  });

  it('filters by state and by the search box', () => {
    const down = renderToString(<ProxiesHealthTable rows={[UP, DOWN]} marks={null} filter={{ ...filter, state: 'down' }} onFilter={noop} busy={null} onCheck={noop} now={NOW} />);
    expect(down).toContain('isp.example.com:10003');
    expect(down).not.toContain('Decodo NY 1');
    expect(proxyMatches(UP, 'ashburn')).toBe(true);
    expect(proxyMatches(UP, '#12')).toBe(true);
    expect(proxyMatches(DOWN, 'wc-1 10003')).toBe(true);
    expect(proxyMatches(DOWN, 'ashburn')).toBe(false);
    expect(renderToString(<ProxiesHealthTable rows={[]} marks={null} filter={filter} onFilter={noop} busy={null} onCheck={noop} now={NOW} />))
      .toContain('fleetProxiesNone');
  });

  it("edits the ERP's own rows, with each one's load, and leaves the homelab's ports alone", () => {
    const editing = { proxies: PROXIES, limit: 2, ipLimit: 3, onEdit: noop, onRemove: noop };
    const html = renderToString(<ProxiesHealthTable rows={[UP, DOWN]} marks={null} filter={filter} onFilter={noop} busy={null} onCheck={noop} editing={editing} now={NOW} />);
    expect(html.match(/fleetProxyEditTitle/g)).toHaveLength(2);   // aria-label and title, one row
    expect(html.match(/aria-label="fleetProxyRemove"/g)).toHaveLength(1);
    expect(html).toContain('fleetProxyUses');
    expect(html).toContain('fp-warn');                 // proxy 1 is at its limit
    const readOnly = renderToString(<ProxiesHealthTable rows={[UP]} marks={null} filter={filter} onFilter={noop} busy={null} editing={{ proxies: PROXIES, limit: 2, ipLimit: 3 }} now={NOW} />);
    expect(readOnly).toContain('fleetProxyUses');
    expect(readOnly).not.toContain('fleetProxyRemove');
  });

  it('marks a crowded exit IP with a dot whose hover gives the reason', () => {
    // The count is the server's (exit_load), the one max_accounts_per_proxy goes by.
    const row = (over: Partial<FleetProxyHealth>) => renderToString(<ProxiesHealthTable rows={[{ ...UP, ...over }]} marks={null} filter={filter} onFilter={noop} busy={null} now={NOW} />);
    expect(row({ exit_load: 4 })).not.toContain('fleet-proxy-crowd');
    const warn = row({ exit_load: 5 });
    expect(warn).toContain('fleet-proxy-crowd is-warn');
    expect(warn).toContain('title="fleetProxyCrowdWarn"');
    expect(row({ exit_load: 10 })).toContain('is-warn');
    const over = row({ exit_load: 11 });
    expect(over).toContain('fleet-proxy-crowd is-over');
    expect(over).toContain('title="fleetProxyCrowdOver"');
    // Ports on one exit IP carry the same count and the dot, even with a filter on.
    const second: FleetProxyHealth = { ...UP, proxy_id: 9, label: 'Decodo NY 9', exit: 'http://isp.example.net:10009', port: 10009, exit_load: 6 };
    const shared = (f: typeof filter | { state: 'all'; source: ''; q: string }) => renderToString(<ProxiesHealthTable rows={[{ ...UP, exit_load: 6 }, second]} marks={null} filter={f} onFilter={noop} busy={null} now={NOW} />);
    expect(shared(filter).match(/fleet-proxy-crowd is-warn/g)).toHaveLength(2);
    expect(shared({ ...filter, q: '10009' }).match(/fleet-proxy-crowd is-warn/g)).toHaveLength(1);
    // A port with no known exit has no IP to count against.
    expect(row({ exit_load: 11, load_ip: null })).not.toContain('fleet-proxy-crowd');
  });

  it('shows a chip with a hover reason for each thing wrong with the exit, and none on a clean row', () => {
    const row = (over: Partial<FleetProxyHealth>) => renderToString(<ProxiesHealthTable rows={[{ ...UP, ...over }]} marks={null} filter={filter} onFilter={noop} busy={null} now={NOW} />);
    expect(row({})).not.toContain('fleet-proxy-flags');
    expect(row({ slots: [{ ...UP.slots[0]!, timezone: 'America/Chicago' }] })).toContain('title="fleetProxyFlagZoneHint"');
    expect(row({ last: { ...UP.last!, at: '2026-10-27T14:30:00Z' } })).toContain('title="fleetProxyFlagStaleHint"');
    expect(row({ state: 'unchecked', last: null })).toContain('title="fleetProxyFlagNeverHint"');
    const failing = row({ state: 'down', last: { ...UP.last!, ok: false, exit_ip: null, timezone: null, error: 'Timed out' } });
    expect(failing).toContain('chip neg');
    expect(failing).toContain('title="fleetProxyFlagFailingHint"');
    const held = row({ slots: [{ ...UP.slots[0]!, held_exit_ip: '198.51.100.4' }] });
    expect(held).toContain('chip neg');
    expect(held).toContain('title="fleetProxyFlagHeldHint"');
    const point = { ip: '203.0.113.9', city: 'Ashburn', region: 'Virginia', country: 'US', timezone: 'America/New_York' };
    expect(row({ exit_change: { at, from: { ...point, city: 'Boston' }, to: point } })).toContain('title="fleetProxyFlagChangedHint"');
  });
});

describe('an exhausted proxy on the Proxies tab', () => {
  const mark = (failed: number, exhausted: boolean) => ({ url: UP.exit, ip: '192.0.2.1', failed, exhausted, exhaustedAt: exhausted ? NOW : null, revivedAt: null, revivedBy: null });
  const table = (m: ReturnType<typeof mark>) =>
    renderToString(<ProxiesHealthTable rows={[DOWN, UP]} marks={[m]} filter={filter} onFilter={noop} busy={null} now={NOW} />);

  it('labels it Rotate IP past the limit, first in the table, and shows the count of five below it', () => {
    const spent = table(mark(5, true));
    expect(spent).toContain('fleetProxyRotateIp');
    expect(spent).toContain('title="fleetProxyRotateExhaustedHint"');
    expect(spent).not.toContain('fleetProxyFailedOf');
    expect(spent.indexOf(`${UP.host}:${UP.port}`)).toBeLessThan(spent.indexOf(`${DOWN.host}:${DOWN.port}`));
    const near = table(mark(3, false));
    expect(near).toContain('fleetProxyFailedOf');
    expect(near).not.toContain('fleetProxyRotateIp');
  });
});
