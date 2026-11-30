import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetTrackingWarningsForTests, pickTrackingClient } from '../src/shipping';
import type { Env } from '../src/types';

// log.ts writes info to console.log and warn/error to console.error.
let out: string[];
let err: string[];
const stubLines = (lines: string[]) => lines.filter((l) => l.includes('tracking is STUBBED'));

beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((line: string) => { out.push(line); });
  vi.spyOn(console, 'error').mockImplementation((line: string) => { err.push(line); });
  _resetTrackingWarningsForTests();
});
afterEach(() => vi.restoreAllMocks());

describe('the Shippo stub line', () => {
  it('says the stub at info on Railway dev', () => {
    pickTrackingClient({ NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'dev' } as Env);
    expect(stubLines(out)).toHaveLength(1);
    expect(JSON.parse(stubLines(out)[0]).level).toBe('info');
    expect(stubLines(err)).toHaveLength(0);
  });

  it('says it at info on a laptop', () => {
    pickTrackingClient({ NODE_ENV: 'development' } as Env);
    expect(stubLines(out)).toHaveLength(1);
    expect(stubLines(err)).toHaveLength(0);
  });

  it('warns in production without a token', () => {
    pickTrackingClient({ NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'production' } as Env);
    _resetTrackingWarningsForTests();
    // The Docker stack: production by NODE_ENV, no Railway name.
    pickTrackingClient({ NODE_ENV: 'production' } as Env);
    expect(stubLines(err).map((l) => JSON.parse(l).level)).toEqual(['warn', 'warn']);
    expect(stubLines(out)).toHaveLength(0);
  });

  it('says it once per process', () => {
    const env = { NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'dev' } as Env;
    pickTrackingClient(env);
    pickTrackingClient(env);
    expect(stubLines(out)).toHaveLength(1);
  });
});
