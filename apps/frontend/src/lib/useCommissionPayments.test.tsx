import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommissionPayments } from './useCommissionPayments';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('./api', async (real) => ({ ...await real<typeof import('./api')>(), api: { get } }));

const { ApiError } = await import('./api');
const { useCommissionPayments } = await import('./useCommissionPayments');

const book = { entries: [] as object[], net: 0 };
const settled = { id: 'b1', amount: -50, settleStatus: 'settled' };
const refused = () => new ApiError(403, 'Forbidden');
const answer = (bank: unknown, rmb: unknown) => get.mockImplementation((path: string) => {
  const r = path.includes('bank-transactions') ? bank : rmb;
  return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
});

// No DOM: the hook is called once and its check() used as a page would.
function payments(previewing: boolean, readable = true): CommissionPayments {
  let held: CommissionPayments | null = null;
  function Page() { held = useCommissionPayments('PO-1', true, { previewing, readable }); return null; }
  renderToString(<Page />);
  return held!;
}

describe('whether the commission is paid', () => {
  beforeEach(() => { get.mockReset(); });

  it('is what the two ledgers say', async () => {
    answer({ payments: [settled], net: -50 }, book);
    expect(await payments(false).check()).toBe(true);
    answer({ payments: [], net: 0 }, book);
    expect(await payments(false).check()).toBe(false);
  });

  it('is not known in a preview that may not read them, which stops nothing', async () => {
    answer(refused(), refused());
    expect(await payments(true).check()).toBe(false);
    answer({ payments: [], net: 0 }, refused());
    expect(await payments(true).check()).toBe(false);
  });

  it('is not asked for in a preview whose role cannot read the ledgers', async () => {
    answer(refused(), refused());
    expect(await payments(true, false).check()).toBe(false);
    expect(get).not.toHaveBeenCalled();
  });

  it('a load that failed still stops the move, in a preview too', async () => {
    const offline = new TypeError('Failed to fetch');
    const broken = new ApiError(500, 'boom');
    answer(refused(), book);
    await expect(payments(false).check()).rejects.toMatchObject({ status: 403 });
    for (const e of [offline, broken]) {
      answer(e, book);
      await expect(payments(false).check()).rejects.toBe(e);
      answer(refused(), e);
      await expect(payments(true).check()).rejects.toBe(e);
    }
  });
});
