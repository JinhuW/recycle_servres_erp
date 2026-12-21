import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { builtInAccess, type WechatRamDdr, type WechatRamPopular, type WechatRamWord } from '@recycle-erp/shared';
import { answerApi, settle, settledReact } from '../../testing/settled';

// With no language provider `t` returns its key.

type Clickable = { children?: unknown; onClick?: () => void };
const { buttons, prefs, at, failures } = vi.hoisted(() => ({
  buttons: [] as Clickable[], prefs: {} as Record<string, unknown>, at: { path: '/' }, failures: [] as unknown[],
}));
vi.mock('react', async (real) => settledReact(await real()));
vi.mock('react/jsx-dev-runtime', async (real) => {
  const r = await real<{ jsxDEV: (...a: unknown[]) => unknown }>();
  return {
    ...r,
    jsxDEV: (...a: unknown[]) => {
      if (a[0] === 'button') buttons.push(a[1] as Clickable);
      return r.jsxDEV(...a);
    },
  };
});
vi.mock('../../lib/errorToast', () => ({ handleFetchError: (e: unknown) => { failures.push(e); }, showSuccessToast: () => undefined }));
vi.mock('../../lib/preferences', () => ({ usePreference: (k: string, v: unknown) => [k in prefs ? prefs[k] : v, () => undefined] }));
vi.mock('../../lib/auth', () => ({
  useAuth: () => ({ user: { id: 'u1', role: 'manager', access: [...builtInAccess('manager')], viewAccess: [...builtInAccess('manager')] }, loading: false }),
}));
vi.mock('../../lib/route', async (real) => ({ ...await real<typeof import('../../lib/route')>(), useRoute: () => ({ path: at.path }) }));
const listens = { addEventListener: () => undefined, removeEventListener: () => undefined };
vi.stubGlobal('window', {
  ...listens, location: { hash: '', pathname: '/' }, setInterval: () => 0, clearInterval: () => undefined,
  history: { state: null, replaceState: (_s: unknown, _t: string, url?: string) => { if (url !== undefined) window.location.hash = url; } },
});

const { useState } = await import('react');
const { api, ApiError } = await import('../../lib/api');
const { wechatApi } = await import('../../lib/wechatMarket');
const { PopularTab } = await import('./WechatPopular');
const { DesktopWechat } = await import('./DesktopWechat');

const DATE = '2026-12-18';
const word = (ddr: WechatRamDdr, code: string): WechatRamWord => ({
  key: code, detail: 'full', ddr, brand: 'Samsung', capacityGb: 32, code, speed: 5600, rank: '2Rx4', form: 'server',
  traders: 3, buyers: 2, sellers: 1, bid: null, ask: null,
  daily: [...Array<null>(28).fill(null), 1, 3], trend: 'up',
});
const answer = (ddr: WechatRamDdr, code: string): WechatRamPopular => ({
  from: '2026-11-19', date: DATE, ddr, ready: true, words: [word(ddr, code)], unplaced: 0, coverage: { groups: 1, priced: 0 },
});

let setDdr: (d: WechatRamDdr) => void = () => undefined;
function Host() {
  const [ddr, set] = useState<WechatRamDdr>('DDR5');
  setDdr = set;
  return <PopularTab date={DATE} ddr={ddr} onDdr={set} />;
}

/** Draws the tab until it rests; `step` sees each pass and may act on it. */
const draw = (step: (html: string) => void = () => undefined) => settle(() => {
  buttons.length = 0;
  const html = renderToString(<Host />);
  step(html);
  return html;
});

beforeEach(() => { failures.length = 0; });

describe('a Popular request that fails', () => {
  it('says so in place of the skeleton, and shows the words once Try again works', async () => {
    const ask = vi.spyOn(wechatApi, 'popular').mockRejectedValue(new ApiError(500, 'boom'));
    const failed = await draw();
    expect(failed).toContain('wxPopFailed');
    expect(failed).not.toContain('skeleton');
    expect(failures).toHaveLength(1);

    ask.mockReset().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(answer('DDR5', 'AGBD'));
    let clicked = false;
    const html = await draw(() => {
      const retry = buttons.find(b => b.children === 'wxPopRetry');
      if (!retry || clicked) return;
      clicked = true;
      retry.onClick!();
    });
    expect(clicked).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(html).toContain('AGBD 32G');
    expect(html).not.toContain('wxPopFailed');
  });

  it.each([404, 400])('says a day answered with %i has no report', async (status) => {
    vi.spyOn(wechatApi, 'popular').mockRejectedValue(new ApiError(status, 'no'));
    const html = await draw();
    expect(html).toContain('wxDayMissing');
    expect(html).not.toContain('skeleton');
    expect(html).not.toContain('wxPopRetry');
    expect(failures).toEqual([]);
  });

  it('is cleared by another generation', async () => {
    vi.spyOn(wechatApi, 'popular').mockImplementation((_d, ddr) =>
      (ddr === 'DDR5' ? Promise.reject(new ApiError(500, 'boom')) : Promise.resolve(answer('DDR4', 'CB2'))));
    const html = await draw(h => { if (h.includes('wxPopFailed')) setDdr('DDR4'); });
    expect(html).toContain('CB2 32G');
    expect(html).not.toContain('wxPopFailed');
  });

  it('does not replace the words of a generation picked since', async () => {
    let fail: (e: Error) => void = () => undefined;
    vi.spyOn(wechatApi, 'popular').mockImplementation((_d, ddr) =>
      (ddr === 'DDR5' ? new Promise((_, reject) => { fail = reject; }) : Promise.resolve(answer('DDR4', 'CB2'))));
    let passes = 0;
    let failedLate = false;
    const html = await draw(h => {
      if (++passes === 2) setDdr('DDR4');
      if (h.includes('CB2 32G') && !failedLate) { failedLate = true; fail(new ApiError(500, 'late')); }
    });
    expect(failedLate).toBe(true);
    expect(html).toContain('CB2 32G');
    expect(html).not.toContain('wxPopFailed');
    expect(failures).toEqual([]);
  });
});

describe('what a Popular word says it lacks', () => {
  const price = { bucket: 'RMB' as const, median: 450, traders: 3 };
  const words: WechatRamWord[] = [
    { ...word('DDR4', 'WFL'), key: 'noForm', detail: 'noForm', speed: 2933, rank: '2Rx8', form: null, bid: price },
    { ...word('DDR4', 'AJR'), key: 'partial', detail: 'partial', speed: null, rank: null, form: null },
  ];
  const ready: WechatRamPopular = { ...answer('DDR4', 'x'), words };
  const list = () => draw(() => {
    const b = buttons.find(x => x.children === 'wxPopList');
    if (b && !(b as { 'aria-pressed'?: boolean })['aria-pressed']) b.onClick!();
  });

  it('keeps the speed and rank of a module missing only server or PC, in the cloud', async () => {
    vi.spyOn(wechatApi, 'popular').mockResolvedValue(ready);
    const html = await draw();
    expect(html).toContain('2933 · 2Rx8 · wxPopNoForm');
    expect(html).toContain('<small>wxPopPartial</small>');
  });
  it('shows its speed, rank and price in the list, marked', async () => {
    vi.spyOn(wechatApi, 'popular').mockResolvedValue(ready);
    const html = await list();
    const [open, partial] = html.split('<tr>').slice(-2);
    expect(open).toContain('wxPopNoForm');
    expect(open).toContain('2933');
    expect(open).toContain('2Rx8');
    expect(open).toContain('450');
    expect(partial).toContain('wxPopPartial');
    expect(partial).not.toContain('wxPopNoForm');
  });
  it('says which prices bid and ask leave out, only where there are words', async () => {
    vi.spyOn(wechatApi, 'popular').mockResolvedValue(ready);
    expect(await draw()).toContain('wxPopPriceRule');
    vi.spyOn(wechatApi, 'popular').mockResolvedValue({ ...ready, words: [] });
    expect(await draw()).not.toContain('wxPopPriceRule');
  });
});

describe('the generation Popular opens on', () => {
  const asked = async (query: string, saved?: WechatRamDdr) => {
    vi.restoreAllMocks();
    delete prefs['wechat.ddr'];
    if (saved) prefs['wechat.ddr'] = saved;
    at.path = `/wechat/${DATE}`;
    window.location.hash = `#${at.path}?view=popular${query}`;
    const log = answerApi(api, {});
    await settle(() => renderToString(<DesktopWechat />));
    return { calls: log.sent.map(s => s.path).filter(p => p.includes('/popular')), hash: window.location.hash };
  };
  const opens = (ddr: WechatRamDdr) => ({
    calls: [`/api/wechat-market/days/${DATE}/popular?ddr=${ddr}`],
    hash: `#/wechat/${DATE}?view=popular&ddr=${ddr.toLowerCase()}`,
  });

  it('is the one in the address, whatever is saved', async () => {
    expect(await asked('&ddr=ddr5', 'DDR4')).toEqual(opens('DDR5'));
    expect(await asked('&ddr=ddr4', 'DDR5')).toEqual(opens('DDR4'));
  });
  it('is the saved one when the address has none', async () => {
    expect(await asked('', 'DDR4')).toEqual(opens('DDR4'));
  });
  it('is DDR5 when nothing is saved either', async () => {
    expect(await asked('')).toEqual(opens('DDR5'));
  });
});
