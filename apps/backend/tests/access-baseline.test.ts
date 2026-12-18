import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestDb, resetDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, EBAY, MARCUS } from './helpers/auth';
import { fillParams, sessionGetPaths } from './helpers/routes';
import { forgetGateMode } from '../src/lib/accessGate';

// What each of today's roles can reach, recorded before roles became editable.
// Later changes to the gate must leave every answer here as it is. Columns:
// manager, purchaser, purchaser with the eBay desk, eBay operator.
// 'denied' is exactly 403; any other answer, even a 404 for the all-zero id,
// means the request got past the role checks.
const FIXTURE = join(__dirname, 'fixtures', 'access-baseline.json');
type Answer = 'denied' | 'reached';
type Row = [Answer, Answer, Answer, Answer];

async function walk(token: string, paths: string[]): Promise<Answer[]> {
  const out: Answer[] = [];
  for (const p of paths) {
    const r = await api('GET', fillParams(p), { token });
    out.push(r.status === 403 ? 'denied' : 'reached');
  }
  return out;
}

describe('access baseline', () => {
  beforeAll(() => {
    // Coordinator and tracker proxies would otherwise call out of the process.
    vi.stubGlobal('fetch', async () => new Response('bad gateway', { status: 502 }));
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  it.each(['log', 'enforce'])('every role reaches what it reached before, with the gate in %s mode', async (mode) => {
    await resetDb();
    const sql = getTestDb();
    await sql`INSERT INTO workspace_settings (key, value) VALUES ('access_gate', ${sql.json(mode)})`;
    forgetGateMode();
    const paths = sessionGetPaths();
    const alex = await loginAs(ALEX);
    const marcus = await loginAs(MARCUS);
    const ebay = await loginAs(EBAY);
    const manager = await walk(alex.token, paths);
    const purchaser = await walk(marcus.token, paths);
    const operator = await walk(ebay.token, paths);
    const grant = await api('PATCH', `/api/members/${marcus.user.id}`, { token: alex.token, body: { ebayAccess: true } });
    expect(grant.status).toBe(200);
    const purchaserEbay = await walk(marcus.token, paths);

    const actual: Record<string, Row> = {};
    paths.forEach((p, i) => {
      actual[`GET ${p}`] = [manager[i]!, purchaser[i]!, purchaserEbay[i]!, operator[i]!];
    });

    if (process.env.UPDATE_ACCESS_BASELINE === '1' && mode === 'log') {
      // One row per line keeps a diff of the fixture readable.
      const rows = Object.entries(actual).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
      writeFileSync(FIXTURE, `{\n${rows.join(',\n')}\n}\n`);
      return;
    }
    const expected = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, Row>;
    const diffs: string[] = [];
    for (const k of Object.keys(actual)) {
      if (!(k in expected)) diffs.push(`new route, not in the fixture: ${k} -> ${actual[k]!.join(',')}`);
      else if (actual[k]!.join() !== expected[k]!.join()) {
        diffs.push(`changed: ${k}\n    was ${expected[k]!.join(',')}\n    now ${actual[k]!.join(',')}`);
      }
    }
    for (const k of Object.keys(expected)) {
      if (!(k in actual)) diffs.push(`route gone, still in the fixture: ${k}`);
    }
    expect(diffs.join('\n')).toBe('');
    expect(expected['GET /api/sell-orders']).toEqual(['reached', 'denied', 'denied', 'denied']);
  });
});
