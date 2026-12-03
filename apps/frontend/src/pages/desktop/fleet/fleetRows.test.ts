import { describe, expect, it } from 'vitest';
import { COORDINATOR, NOW, POOL, RELEASE, SLOTS, WORKERS } from './fixtures';
import { FLEET_ROW_KINDS, fleetCloakRoom, hostBays, rowCloakSwitchable, rowStockRevertible, filterFleetRows, fleetRowCounts, fleetRowHosts, fleetRows, fleetRunning, releasableRows, rowProxy, sortFleetRows, type FleetRow, type HostBay } from './fleetRows';
import type { FleetProxyHealth } from '../../../lib/fleet';

const input = { slots: SLOTS, workers: WORKERS, release: RELEASE, coordinator: COORDINATOR, challenges: null, pool: POOL };
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

describe('fleetRows', () => {
  it('does not duplicate a pool account mentioned by an old coordinator worker', () => {
    const worker = { ...COORDINATOR.workers[0], worker_id: 'retired-worker', session: { ...COORDINATOR.workers[0].session!, fb_user_id: POOL[0].uid } };
    const rows = fleetRows({ ...input, coordinator: { ...COORDINATOR, workers: [worker] } }, NOW);
    expect(rows.some(r => r.key === 'coord:retired-worker')).toBe(false);
  });
  const rows = fleetRows(input, NOW);
  const by = (key: string) => rows.find(r => r.key === key)!;

  it('is one row per worker, running ones first, by worker id; idle accounts are not rows', () => {
    expect(rows.map(r => r.key)).toEqual([
      'erp:homelab-1', 'erp:homelab-2', 'erp:homelab-3', 'erp:homelab-4', 'coord:homelab-5', 'erp:worker-60-14-1',
      // the coordinator's worker that never reported; the retired one is not a row
      'coord:homelab-9',
    ]);
    expect(rows.some(r => r.no === 33 || r.no === 44 || r.no === 51)).toBe(false);
  });
  it('reads an ERP worker with the slot it holds', () => {
    expect(by('erp:homelab-1')).toMatchObject({ no: 4, kind: 'healthy', running: true, host: 'homelab', workerId: 'homelab-1', epoch: 3, minutes: 212, budget: 360, version: '0.14.0', source: 'erp' });
    expect(by('erp:homelab-3')).toMatchObject({ kind: 'healthy', replacingTo: '0.14.0', now: { city: 'houston', cityName: 'Houston, TX', item: 'server_ram', home: false } });
    expect(by('erp:homelab-4')).toMatchObject({ kind: 'healthy', running: true, state: 'DEGRADED' });
    expect(by('erp:homelab-2')).toMatchObject({ kind: 'parked', running: true, state: 'SESSION_EXPIRED' });
    expect(by('erp:worker-60-14-1').now).toMatchObject({ city: 'philly', home: false });
  });
  it('reads a worker parked on a page that would not load as resumable, with its error', () => {
    // A slot carries its worker, and the row reads that one.
    const reporting = (state: string, detail: Record<string, unknown>) => fleetRows({
      ...input, slots: SLOTS.map(s => s.account_no === 4 ? { ...s, worker: { ...s.worker!, state, detail } } : s),
    }, NOW).find(r => r.key === 'erp:homelab-1')!;
    expect(reporting('DEAD', { reason: 'connect_failed', operator: true, error: 'Page.goto: Timeout 60000ms exceeded.' }))
      .toMatchObject({ kind: 'parked', running: true, resumable: true, parkError: 'Page.goto: Timeout 60000ms exceeded.', resume: null });
    expect(reporting('DEAD', { reason: 'login_failed' }).resumable).toBe(false);
    expect(by('coord:homelab-5').resumable).toBe(false);
  });
  it('reads a running worker whose slot a manager parked as parked', () => {
    const parkedSlots = SLOTS.map(s => s.account_no === 4 ? { ...s, parked: true } : s);
    const row = fleetRows({ ...input, slots: parkedSlots }, NOW).find(r => r.key === 'erp:homelab-1');
    expect(row).toMatchObject({ kind: 'parked', running: true, state: 'HEALTHY' });
  });
  it('keeps a silent worker as parked for a week, then drops it', () => {
    const silent = { ...WORKERS[4], worker_id: 'worker-60-14-2', account_no: 33, task: null, last_heartbeat_at: ago(120) };
    const gone = { ...WORKERS[4], worker_id: 'worker-60-14-3', account_no: 40, task: null, last_heartbeat_at: ago(60 * 24 * 8) };
    const more = fleetRows({ ...input, workers: [...WORKERS, silent, gone] }, NOW);
    const row = more.find(r => r.key === 'erp:worker-60-14-2');
    // Slot 33 lapsed and no longer names it: the account is shown, the lease is not.
    expect(row).toMatchObject({ kind: 'parked', running: false, no: 33, host: 'worker-60-14', epoch: null, leaseExpires: null, vncPort: null, now: null });
    expect(more.at(-1)?.key).toBe('erp:worker-60-14-2');
    expect(more.some(r => r.key === 'erp:worker-60-14-3')).toBe(false);
  });
  it('reads a worker whose account another worker took as free', () => {
    const silent = { ...WORKERS[0], worker_id: 'homelab-14', account_no: 4, task: null, last_heartbeat_at: ago(280) };
    const more = fleetRows({ ...input, workers: [...WORKERS, silent] }, NOW);
    const row = more.find(r => r.workerId === 'homelab-14')!;
    // Account 4 is homelab-1's now: the row names it as the one it had, but not homelab-1's minutes.
    expect(row).toMatchObject({ kind: 'free', running: false, no: 4, epoch: null, minutes: null, budget: null });
    expect(row.slot?.worker_id).toBe('homelab-1');
    // Nothing of its own to release.
    expect(releasableRows(more).release.some(r => r.workerId === 'homelab-14')).toBe(false);
    // Still reporting after the claim that fenced it: free already.
    const live = fleetRows({ ...input, workers: [...WORKERS, { ...silent, last_heartbeat_at: ago(0.2) }] }, NOW);
    expect(live.find(r => r.workerId === 'homelab-14')).toMatchObject({ kind: 'free', running: true });
  });
  it('reads a silent worker on a lapsed slot no one holds as parked', () => {
    const silent = { ...WORKERS[0], worker_id: 'homelab-14', account_no: 33, task: null, last_heartbeat_at: ago(280) };
    const row = fleetRows({ ...input, workers: [...WORKERS, silent] }, NOW).find(r => r.workerId === 'homelab-14')!;
    expect(row).toMatchObject({ kind: 'parked', running: false, no: 33 });
  });
  it('reads a stopped worker whose account left the fleet as free', () => {
    const silent = (worker_id: string, account_no: number) =>
      ({ ...WORKERS[0], worker_id, account_no, task: null, last_heartbeat_at: ago(30) });
    // Account 70 has no slot (retired).
    const more = fleetRows({ ...input, workers: [...WORKERS, silent('homelab-7', 70)] }, NOW);
    expect(more.find(r => r.workerId === 'homelab-7')).toMatchObject({ kind: 'free', running: false, no: 70, slot: null });
    expect(fleetRowCounts(more)).toMatchObject({ free: 1 });
    expect(fleetRunning(more)).toEqual(fleetRunning(rows));
    // Still reporting, it is free already (its next call is refused) but still counts as running.
    const live = fleetRows({ ...input, workers: [...WORKERS, { ...silent('homelab-7', 70), last_heartbeat_at: ago(0.2) }] }, NOW);
    expect(live.find(r => r.workerId === 'homelab-7')).toMatchObject({ kind: 'free', running: true });
  });
  it('leaves out a free worker once its host no longer reports its container', () => {
    const free = { ...WORKERS[0], worker_id: 'homelab-7', host_id: 'homelab', account_no: 70, task: null, last_heartbeat_at: ago(30) };
    const report = (ids: string[]) => ({ version: '1', containers: ids.map(worker_id => ({ worker_id, image: 'img:1', state: 'exited', started_at: null })) });
    const rowsWith = (hosts: Parameters<typeof fleetRows>[0]['hosts']) =>
      fleetRows({ ...input, workers: [...WORKERS, free], hosts }, NOW).find(r => r.workerId === 'homelab-7');
    expect(rowsWith([{ host_id: 'homelab', report: report(['homelab-1']) }])).toBeUndefined();
    expect(rowsWith([{ host_id: 'homelab', report: report(['homelab-1', 'homelab-7']) }])?.kind).toBe('free');
    // No report yet: unknown is not gone.
    expect(rowsWith([{ host_id: 'homelab', report: null }])?.kind).toBe('free');
  });
  it('reads a free worker from its host report, not its last heartbeat', () => {
    const free = { ...WORKERS[0], worker_id: 'homelab-7', host_id: 'homelab', account_no: 70, vnc_port: 5907, last_heartbeat_at: ago(5) };
    const report = (state: string) => ({ version: '1', containers: [{ worker_id: 'homelab-7', image: 'img:1', state, started_at: null }] });
    const rowWith = (hosts: Parameters<typeof fleetRows>[0]['hosts']) =>
      fleetRows({ ...input, workers: [...WORKERS, free], hosts }, NOW).find(r => r.workerId === 'homelab-7');
    expect(rowWith([{ host_id: 'homelab', report: report('exited') }]))
      .toMatchObject({ kind: 'free', running: false, vncPort: null, now: null, task: null, no: 70 });
    // Removed by the agent: gone now, not when the heartbeat ages out.
    expect(rowWith([{ host_id: 'homelab', report: { version: '1', containers: [] } }])).toBeUndefined();
    // Still up, or nothing reported: the heartbeat stands.
    expect(rowWith([{ host_id: 'homelab', report: report('running') }])).toMatchObject({ running: true, vncPort: 5907 });
    expect(rowWith([{ host_id: 'homelab', report: null }])).toMatchObject({ running: true, vncPort: 5907 });
  });
  it('sorts a free worker as holding no account', () => {
    const free = { ...WORKERS[0], worker_id: 'homelab-7', host_id: 'homelab', account_no: 1, task: null, last_heartbeat_at: ago(30) };
    const sorted = sortFleetRows(fleetRows({ ...input, workers: [...WORKERS, free] }, NOW), 'account', 'asc');
    const held = sorted.filter(r => r.no !== null && r.kind !== 'free').length;
    expect(sorted.findIndex(r => r.workerId === 'homelab-7')).toBeGreaterThanOrEqual(held);
  });
  it('leaves out a parked worker above the count once its host removed its container', () => {
    const parked = { ...WORKERS[0], worker_id: 'homelab-7', host_id: 'homelab', account_no: 33, state: 'CHECKPOINT', task: null, last_heartbeat_at: ago(30) };
    const report = { version: '1', containers: [{ worker_id: 'homelab-1', image: 'img:2', state: 'running', started_at: null }] };
    const rowWith = (count: number) => fleetRows({
      ...input, workers: [...WORKERS, parked], hosts: [{ host_id: 'homelab', report, desired: { count, image: 'img:2', version: '0.14.0', roll: null as never } }],
    }, NOW).find(r => r.workerId === 'homelab-7');
    expect(rowWith(4)).toBeUndefined();
    // Within the count the agent runs it again: still a row.
    expect(rowWith(8)?.kind).toBe('parked');
  });
  it('reads a stopped worker of a deleted host as parked, not free: no agent starts it', () => {
    const gone = { ...WORKERS[0], worker_id: 'gone-1', host_id: 'gone', account_no: 70, task: null, last_heartbeat_at: ago(30) };
    const more = fleetRows({ ...input, workers: [...WORKERS, gone], hosts: [{ host_id: 'homelab' }] }, NOW);
    expect(more.find(r => r.workerId === 'gone-1')?.kind).toBe('parked');
  });
  it('releases the lost and the manager-parked accounts, once each, and counts the rest', () => {
    const silent = { ...WORKERS[0], worker_id: 'worker-60-14-2', host_id: 'worker-60-14', account_no: 33, task: null, last_heartbeat_at: ago(120) };
    const parked = { ...WORKERS[0], worker_id: 'homelab-8', account_no: 44, state: 'CHECKPOINT', task: null, last_heartbeat_at: ago(120) };
    const more = fleetRows({ ...input, workers: [...WORKERS, silent, parked] }, NOW);
    const { release, skipped } = releasableRows(more);
    // homelab-2 reports SESSION_EXPIRED on its own slot; slot 44 is parked.
    expect(release.map(r => [r.workerId, r.slot?.account_no])).toEqual([['homelab-2', 7], ['homelab-8', 44]]);
    // The silent worker on a good account and the coordinator's homelab-9.
    expect(skipped).toBe(2);
    expect(releasableRows(rows.filter(r => r.kind === 'healthy'))).toEqual({ release: [], skipped: 0 });
  });
  it('lets the ERP win when both sources know a worker', () => {
    expect(rows.some(r => r.key === 'coord:homelab-1')).toBe(false);
  });
  it('reads a coordinator worker with its pool account, on homelab', () => {
    expect(by('coord:homelab-5')).toMatchObject({
      no: 50, kind: 'healthy', running: true, host: 'homelab', workerId: 'homelab-5', vncPort: 5905, minutes: 120, budget: 360, version: '0.13.18', epoch: null,
      now: { city: 'la', item: 'server_ram', home: true },
    });
    expect(by('coord:homelab-9')).toMatchObject({ no: null, kind: 'parked', running: false, host: 'homelab', heartbeat: null });
  });
  it('counts the legend and the foot', () => {
    expect(fleetRowCounts(rows)).toEqual({ all: 7, healthy: 5, free: 0, parked: 2 });
    expect(fleetRunning(rows)).toEqual({ running: 5, hosts: 2 });
    expect(fleetRowHosts(rows, ['worker-60-14', 'office-mini'])).toEqual(['homelab', 'office-mini', 'worker-60-14']);
  });
  it('has three kinds, and no row for a retired coordinator worker', () => {
    expect(FLEET_ROW_KINDS).toEqual(['healthy', 'free', 'parked']);
    expect(rows.some(r => r.workerId === 'homelab-20')).toBe(false);
    expect(filterFleetRows(rows, { kind: 'parked', host: '', q: '' }).map(r => r.key)).toEqual(['erp:homelab-2', 'coord:homelab-9']);
    const lone = fleetRows({ ...input, workers: [], slots: [], coordinator: { ...COORDINATOR, workers: [COORDINATOR.workers[3]] } }, NOW);
    expect(lone).toEqual([]);
    expect(fleetRowHosts(lone, [])).toEqual([]);
  });
  it('sorts by a column, empty cells last either way', () => {
    const ids = (col: Parameters<typeof sortFleetRows>[1], dir: 'asc' | 'desc') => sortFleetRows(rows, col, dir).map(r => r.workerId);
    expect(ids('worker', 'desc')).toEqual(['worker-60-14-1', 'homelab-9', 'homelab-5', 'homelab-4', 'homelab-3', 'homelab-2', 'homelab-1']);
    expect(ids('state', 'asc').slice(-2).sort()).toEqual(['homelab-2', 'homelab-9']);
    // homelab-9 has no account: last whichever way.
    expect(ids('account', 'asc').at(-1)).toBe('homelab-9');
    expect(ids('account', 'desc').at(-1)).toBe('homelab-9');
    const today = sortFleetRows(rows, 'today', 'desc').map(r => r.minutes);
    expect(today.filter(m => m !== null)).toEqual([...today.filter(m => m !== null)].sort((a, b) => b! - a!));
  });
  it('filters by kind, host and text', () => {
    expect(filterFleetRows(rows, { kind: 'healthy', host: 'homelab', q: 'homelab-3' }).map(r => r.key)).toEqual(['erp:homelab-3']);
    expect(filterFleetRows(rows, { kind: 'all', host: 'worker-60-14', q: '' }).map(r => r.key)).toEqual(['erp:worker-60-14-1']);
    expect(filterFleetRows(rows, { kind: 'all', host: '', q: 'houston' }).map(r => r.key)).toEqual(['erp:homelab-3']);
    expect(filterFleetRows(rows, { kind: 'all', host: '', q: 'account 50' }).map(r => r.key)).toEqual(['coord:homelab-5']);
  });
  it('keeps the ERP rows in place when the coordinator answers late', () => {
    const early = fleetRows({ ...input, coordinator: null, challenges: null }, NOW).map(r => r.key);
    const late = rows.map(r => r.key);
    expect(late.filter(k => early.includes(k))).toEqual(early);
    expect(late.filter(k => !early.includes(k))).toEqual(['coord:homelab-5', 'coord:homelab-9']);
  });
  it('reads a pool summary row as it reads a snapshot row', () => {
    const summary = POOL.map(a => ({ no: a.no, uid: a.uid, status: a.status, holder: a.holder, note: a.note }));
    expect(fleetRows({ ...input, pool: summary }, NOW).map(r => [r.key, r.kind])).toEqual(rows.map(r => [r.key, r.kind]));
  });
  it('stands without the coordinator and the pool', () => {
    const bare = fleetRows({ slots: SLOTS, workers: WORKERS, release: null, coordinator: null, challenges: null, pool: null }, NOW);
    expect(bare.length).toBe(WORKERS.length);
    expect(bare.find(r => r.key === 'erp:homelab-3')?.kind).toBe('healthy');
  });
});

describe('hostBays', () => {
  const row = (workerId: string, host = 'h') => ({ key: `erp:${workerId}`, workerId, host }) as FleetRow;
  const ids = (bays: readonly HostBay[]) => bays.map(b => b.row?.workerId ?? null);
  it('puts a numbered worker in its own bay and pads to capacity', () => {
    expect(ids(hostBays({ host_id: 'h', capacity: 4 }, [row('h-3'), row('h-1')]))).toEqual(['h-1', null, 'h-3', null]);
  });
  it('fills the first free bays with workers named any other way', () => {
    expect(ids(hostBays({ host_id: 'h', capacity: 3 }, [row('nyc'), row('h-1')]))).toEqual(['h-1', 'nyc', null]);
  });
  it('keeps a worker past capacity, without empty bays up to it', () => {
    expect(ids(hostBays({ host_id: 'h', capacity: 2 }, [row('h-9'), row('h-1')]))).toEqual(['h-1', null, 'h-9']);
  });
  it('reads only its own host, and a host with no capacity has only its workers', () => {
    expect(ids(hostBays({ host_id: 'h', capacity: 0 }, [row('x-1', 'x'), row('h-1')]))).toEqual(['h-1']);
  });
  it('gives every bay its own key', () => {
    const keys = hostBays({ host_id: 'h', capacity: 2 }, [row('h-1'), row('h-1'), row('h-7')]).map(b => b.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('rowCloakSwitchable', () => {
  const rows = fleetRows(input, NOW);
  const by = (key: string) => rows.find(r => r.key === key)!;
  const open = { enabled: true, used: 0, max: 1 };
  it('offers the switch for an account that lost its session, while a seat is free', () => {
    expect(rowCloakSwitchable(by('erp:homelab-2'), open)).toBe(true);           // SESSION_EXPIRED on its own slot
    expect(rowCloakSwitchable(by('erp:homelab-2'), { ...open, enabled: false })).toBe(false);
    expect(rowCloakSwitchable(by('erp:homelab-2'), { ...open, used: 1 })).toBe(false);
  });
  it('never for a live session, a coordinator worker or a slot seeded already', () => {
    expect(rowCloakSwitchable(by('erp:homelab-1'), open)).toBe(false);          // HEALTHY
    expect(rowCloakSwitchable(by('erp:homelab-4'), open)).toBe(false);          // DEGRADED still holds the session
    expect(rowCloakSwitchable(by('coord:homelab-5'), open)).toBe(false);
    const seeded = fleetRows({
      ...input, slots: SLOTS.map(s => s.account_no === 7 ? { ...s, device: { viewport: [1366, 645] as [number, number], timezone: 'UTC', locale: 'en-US', browser_engine: 'stock' as const, cloak_seed: 12345, cloak_gpu: 'Intel' as const } } : s),
    }, NOW).find(r => r.key === 'erp:homelab-2')!;
    expect(rowCloakSwitchable(seeded, open)).toBe(false);
  });
  const parkedAs = (account_state: string | null, over: Partial<(typeof SLOTS)[number]> = {}) => fleetRows({
    ...input, slots: SLOTS.map(s => s.account_no === 4 ? { ...s, parked: true, worker_id: null, lease_expires_at: null, account_state, ...over } : s),
  }, NOW).find(r => r.key === 'erp:homelab-1')!;
  it('never for a parked slot whose account was healthy or is booting: the park keeps its session', () => {
    expect(rowCloakSwitchable(parkedAs('HEALTHY'), open)).toBe(false);
    expect(rowCloakSwitchable(parkedAs(null), open)).toBe(false);
  });
  it('offers it for a parked slot whose account went CHECKPOINT, and for one never logged in', () => {
    expect(rowCloakSwitchable(parkedAs('CHECKPOINT'), open)).toBe(true);
    expect(rowCloakSwitchable(parkedAs(null, { epoch: 0, has_session: false }), open)).toBe(true);
  });
  it('offers it for an account no fleet worker held that came with the seller\'s cookie', () => {
    expect(rowCloakSwitchable(parkedAs(null, { epoch: 0, has_session: true, fleet_held: false }), open)).toBe(true);
    expect(rowCloakSwitchable(parkedAs(null, { epoch: 0, has_session: true, fleet_held: true }), open)).toBe(false);
  });
  it('reads the account\'s own state, not the state of the worker row it shares', () => {
    // homelab-2's worker row says SESSION_EXPIRED, but the account's own last state is HEALTHY.
    const moved = fleetRows({ ...input, slots: SLOTS.map(s => s.account_no === 7 ? { ...s, account_state: 'HEALTHY' } : s) }, NOW)
      .find(r => r.key === 'erp:homelab-2')!;
    expect(rowCloakSwitchable(moved, open)).toBe(false);
  });
  it('offers Back to stock only for a cloak slot no worker can be starting on', () => {
    const cloak = { viewport: [1366, 645] as [number, number], timezone: 'UTC', locale: 'en-US', browser_engine: 'cloak' as const, cloak_seed: 12345 };
    expect(rowStockRevertible(parkedAs(null, { device: cloak }))).toBe(true);
    expect(rowStockRevertible(parkedAs(null))).toBe(false);
    const booting = fleetRows({ ...input, slots: SLOTS.map(s => s.account_no === 4 ? { ...s, device: cloak, account_state: null } : s) }, NOW)
      .find(r => r.key === 'erp:homelab-1')!;
    expect(rowStockRevertible(booting)).toBe(false);
  });
  it('counts the seats the slots use', () => {
    const cloaked = SLOTS.map(s => s.account_no === 31 ? { ...s, device: { viewport: [1366, 645] as [number, number], timezone: 'UTC', locale: 'en-US', browser_engine: 'cloak' as const, cloak_seed: 12345 } } : s);
    expect(fleetCloakRoom({ cloak_enabled: true, cloak_max_slots: 1 }, cloaked)).toEqual({ enabled: true, used: 1, max: 1 });
    expect(fleetCloakRoom(null, SLOTS)).toEqual({ enabled: false, used: 0, max: 0 });
  });
});

describe('rowProxy', () => {
  const rows = fleetRows(input, NOW);
  const by = (key: string) => rows.find(r => r.key === key)!;
  const health = (over: Partial<FleetProxyHealth>): FleetProxyHealth => ({
    exit: 'http://p.example:1', source: 'erp', proxy_id: null, label: null, host: 'p.example', port: 1, slots: [], workers: [],
    state: 'up', last: null, exit_change: null, previous_ip: null, load_ip: null, exit_load: 0, uptime: null, checks: 0, buckets: [], ...over,
  });
  it('finds an ERP worker\'s proxy by the account it holds, and a homelab worker\'s by its worker id', () => {
    const erp = by('erp:homelab-1');
    const listed = health({ proxy_id: 7, slots: [{ account_no: erp.slot!.account_no, pool_status: 'active', parked: false, leased: true, timezone: null, held_exit_ip: null }] });
    const port = health({ source: 'coordinator', workers: ['homelab-5'] });
    expect(rowProxy(erp, [port, listed])).toBe(listed);
    expect(rowProxy(by('coord:homelab-5'), [listed, port])).toBe(port);
    expect(rowProxy(by('coord:homelab-9'), [listed, port])).toBeNull();
  });
});
