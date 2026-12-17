import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from './types';

// A refused call asks the server what the member holds now: that is how an
// open tab learns its role was edited.
const me: User = {
  id: 'u1', email: 'a@x.io', name: 'Alex', initials: 'A', role: 'purchaser', team: null, language: 'en',
  roleId: 'acc', roleName: 'Accountant', access: ['payments.view'], viewAccess: ['payments.view'],
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn<(path: string) => Promise<Response>>();
const showDialog = vi.fn();
vi.stubGlobal('fetch', fetchMock);
vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => undefined, __showErrorDialog: showDialog, location: { href: '' } });

let answer: () => Promise<Response>;
let current: User | null;
let api: typeof import('./api');
let auth: typeof import('./auth');
let errors: typeof import('./errorToast');
let stop: () => void;
const meCalls = () => fetchMock.mock.calls.filter(([p]) => p === '/api/me').length;
const refused = async (path = '/api/bank-transactions') =>
  api.api.get(path).then(() => { throw new Error('not refused'); }, (e: unknown) => e as InstanceType<typeof api.ApiError>);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  fetchMock.mockReset();
  showDialog.mockReset();
  current = me;
  answer = async () => json(200, { user: me });
  fetchMock.mockImplementation(async (path) => (path === '/api/me' ? answer() : json(403, { error: 'Forbidden' })));
  api = await import('./api');
  auth = await import('./auth');
  errors = await import('./errorToast');
  stop = api.onForbidden(() => auth.rereadAccess(() => current, (u) => { current = u; }));
});
afterEach(() => { stop(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a refused call', () => {
  it('reads /api/me once for three in a row, and again after ten seconds', async () => {
    await refused();
    await refused();
    await refused();
    expect(meCalls()).toBe(1);
    vi.advanceTimersByTime(9_900);
    await refused();
    expect(meCalls()).toBe(1);
    vi.advanceTimersByTime(200);
    await refused();
    expect(meCalls()).toBe(2);
  });

  it('shares one read between calls refused together', async () => {
    await Promise.all([refused(), refused('/api/internal-transactions'), refused()]);
    expect(meCalls()).toBe(1);
  });

  it('still says so when the access is what it was', async () => {
    const was = current;
    const e = await refused();
    expect(e.status).toBe(403);
    expect(current).toBe(was);
    errors.handleFetchError(e);
    expect(showDialog).toHaveBeenCalledTimes(1);
  });

  it('takes the new access and opens no dialog when a role was edited', async () => {
    answer = async () => json(200, { user: { ...me, access: [], viewAccess: [], name: 'Someone', language: 'zh' } });
    const all = await Promise.all([refused(), refused()]);
    expect(current).toMatchObject({ access: [], viewAccess: [] });
    // Only what they hold is taken: the rest of the app keeps its copy.
    expect(current).toMatchObject({ name: 'Alex', language: 'en' });
    all.forEach(errors.handleFetchError);
    expect(showDialog).not.toHaveBeenCalled();
  });

  it('keeps a refusal that gives its own reason, whatever else changed', async () => {
    answer = async () => json(200, { user: { ...me, access: [], viewAccess: [] } });
    fetchMock.mockImplementation(async (path) => (path === '/api/me' ? answer() : json(403, { error: 'This PO is closed' })));
    errors.handleFetchError(await refused());
    expect(showDialog).toHaveBeenCalledTimes(1);
  });

  it('is only itself when /api/me cannot be read, or answers for someone else', async () => {
    answer = async () => json(500, {});
    expect((await refused()).status).toBe(403);
    expect(current).toBe(me);
    vi.advanceTimersByTime(10_001);
    answer = async () => json(200, { user: { ...me, id: 'u2', viewAccess: [] } });
    expect((await refused()).status).toBe(403);
    expect(current).toBe(me);
  });

  it('never asks about a refusal from /api/me itself', async () => {
    fetchMock.mockImplementation(async () => json(403, { error: 'Forbidden' }));
    expect((await refused('/api/me')).status).toBe(403);
    expect(meCalls()).toBe(1);
  });
});
