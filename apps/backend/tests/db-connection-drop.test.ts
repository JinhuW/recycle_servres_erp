// A Postgres restart closes connections mid-transaction. postgres.js then
// writes its ROLLBACK from a timer, to a socket that is already gone; unpatched
// (patches/postgres@3.4.9.patch) that throws where no caller can catch it and
// takes the whole process down. Run in a child, since the failure is an exit.

import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./helpers/db-connection-drop.mjs', import.meta.url));

describe('a database connection dropped mid-transaction', () => {
  it.each(['closed-on-query', 'reset-on-query', 'closed-while-idle'])('%s: the caller gets the error and the pool reconnects', (mode) => {
    const r = spawnSync(process.execPath, [script, mode], { encoding: 'utf8', timeout: 20_000 });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ begin: 'CONNECTION_CLOSED', next: 'ok' });
  });
});
