import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { getTestDb, resetDb } from './helpers/db';

// 0293 ran on the seed when the template was built; these replay it over rows
// shaped like the ones it was written for.
const MIGRATION = readFileSync(
  fileURLToPath(new URL('../migrations/0293_market_cleanup_fakes_and_typos.sql', import.meta.url)), 'utf8');

async function part(id: string, category: string, pn: string, over: Record<string, unknown> = {}) {
  const db = getTestDb();
  await db`INSERT INTO ref_prices ${db({
    id, category, part_number: pn, label: pn, target: null, low_price: null, high_price: null,
    avg_sell: null, ...over,
  })}`;
}

const pnOf = async (id: string) =>
  (await getTestDb()<{ part_number: string; label: string }[]>`
    SELECT part_number, label FROM ref_prices WHERE id = ${id}`)[0] ?? null;

beforeEach(async () => { await resetDb(); });

describe('0293 Market cleanup', () => {
  it('deletes the rows that are not products, and only those', async () => {
    await part('f1', 'Other', '1');
    await part('f2', 'Other', 'n/a');
    await part('f3', 'Other', 'SMOKETEST-DUP-01');
    await part('k1', 'RAM', '1');   // a RAM row is left alone
    await part('k2', 'Other', 'i5-10500');
    await getTestDb().unsafe(MIGRATION);
    expect(await pnOf('f1')).toBeNull();
    expect(await pnOf('f2')).toBeNull();
    expect(await pnOf('f3')).toBeNull();
    expect(await pnOf('k1')).not.toBeNull();
    expect(await pnOf('k2')).not.toBeNull();
  });

  it('merges a typo row into the correct one, keeping the newer price and the history', async () => {
    const db = getTestDb();
    await part('win', 'RAM', 'M393A2K40BB1-CRC0Q', {
      label: 'Samsung 16GB Server RDIMM 1Rx4 2400', last_price: 80, last_price_at: new Date('2026-11-01'),
      last_price_source: 'sale:SO-1',
    });
    await part('lose', 'RAM', 'M393A2K40BB1-CRCOQ', {
      last_price: 57, last_price_at: new Date('2026-11-20'), last_price_source: 'sale:SO-2',
    });
    await db`INSERT INTO ref_price_events (ref_price_id, price, source) VALUES ('lose', 57, 'sale:SO-2')`;
    const [line] = await db<{ id: string }[]>`SELECT id FROM order_lines LIMIT 1`;
    await db`UPDATE order_lines SET part_number = 'M393A2K40BB1-CRCOQ' WHERE id = ${line.id}`;

    await db.unsafe(MIGRATION);

    expect(await pnOf('lose')).toBeNull();
    const [w] = await db<{ last_price: string; last_price_source: string; label: string }[]>`
      SELECT last_price, last_price_source, label FROM ref_prices WHERE id = 'win'`;
    expect(w).toEqual({ last_price: '57.00', last_price_source: 'sale:SO-2', label: 'Samsung 16GB Server RDIMM 1Rx4 2400' });
    expect(await db`SELECT 1 FROM ref_price_events WHERE ref_price_id = 'win' AND source = 'sale:SO-2'`).toHaveLength(1);
    const [l] = await db<{ part_number: string }[]>`SELECT part_number FROM order_lines WHERE id = ${line.id}`;
    expect(l.part_number).toBe('M393A2K40BB1-CRC0Q');
  });

  it('re-spells a typo row in place when the correct one does not exist, and fixes a hash label', async () => {
    await part('only', 'SSD', 'MTFDDAV512TBN-1ARIZABDA', {
      label: 'Micron 512GB', ebay_skip: 'no_match', ebay_checked_at: new Date(),
    });
    await part('hash', 'Other', 'I7-10700t', { label: 'b5faf289' });
    await getTestDb().unsafe(MIGRATION);
    expect(await pnOf('only')).toEqual({ part_number: 'MTFDDAV512TBN-1AR1ZABDA', label: 'Micron 512GB' });
    const [e] = await getTestDb()`SELECT ebay_checked_at, ebay_skip FROM ref_prices WHERE id = 'only'`;
    expect(e).toEqual({ ebay_checked_at: null, ebay_skip: null });
    expect(await pnOf('hash')).toEqual({ part_number: 'I7-10700t', label: 'I7-10700t' });
  });

  it('keeps the letter O where the maker uses it', async () => {
    await part('ddr5', 'RAM', 'M425R2GA3BB0-CQK0L');
    await part('adata', 'RAM', 'A01P24HC8T1-BPGS');
    await getTestDb().unsafe(MIGRATION);
    expect((await pnOf('ddr5'))!.part_number).toBe('M425R2GA3BB0-CQKOL');
    expect((await pnOf('adata'))!.part_number).toBe('AO1P24HC8T1-BPGS');
  });
});
