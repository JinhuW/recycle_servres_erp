import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Roles are sets of accesses, so a check on the role itself shuts out every
// custom one. The checks that still ask for the Manager role are counted here
// and may only go down.
const SRC = join(__dirname, '..', 'src');
const CHECK = /\brole\s*[!=]==?\s*'manager'|requireManager\b|managerOnly\b/g;

function counted(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of (readdirSync(SRC, { recursive: true }) as string[]).sort()) {
    if (!name.endsWith('.ts')) continue;
    const n = (readFileSync(join(SRC, name), 'utf8').match(CHECK) ?? []).length;
    if (n > 0) out[name] = n;
  }
  return out;
}

function problems(recorded: Record<string, number>, found: Record<string, number>): string[] {
  return [...new Set([...Object.keys(recorded), ...Object.keys(found)])].sort().flatMap((file) => {
    const was = recorded[file] ?? 0;
    const now = found[file] ?? 0;
    if (now > was) return [`src/${file}: ${now} role checks, ${was} recorded: ask can(user, key) instead`];
    if (now < was) return [`src/${file}: ${now} role checks, ${was} recorded: lower the recorded count in tests/fixtures/role-checks.json`];
    return [];
  });
}

describe('role checks', () => {
  it('only ever go down', () => {
    const recorded = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'role-checks.json'), 'utf8')) as Record<string, number>;
    expect(problems(recorded, counted())).toEqual([]);
  });

  it('names the file and both counts', () => {
    expect(problems({ 'a.ts': 1, 'b.ts': 2 }, { 'a.ts': 2, 'c.ts': 1 })).toEqual([
      'src/a.ts: 2 role checks, 1 recorded: ask can(user, key) instead',
      'src/b.ts: 0 role checks, 2 recorded: lower the recorded count in tests/fixtures/role-checks.json',
      'src/c.ts: 1 role checks, 0 recorded: ask can(user, key) instead',
    ]);
  });
});
