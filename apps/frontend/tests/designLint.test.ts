import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

// DESIGN.md §3 and §9: a font size is a `var(--text-*)` token, and a token
// never carries a hex fallback (`var(--neg, #c0392b)`): the tokens always
// load, and the fallback is a second colour that drifts from the first. The
// codebase predates the rule (DESIGN.md §11), so this is a ratchet: each file
// may hold at most the count it had when the rule landed, recorded in
// designLint.baseline.json. New code adds none; a file that is swept gets a
// lower number by re-running with UPDATE_DESIGN_BASELINE=1.
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', 'src');
const BASELINE = join(HERE, 'designLint.baseline.json');

const RULES: Record<string, { files: RegExp; pattern: RegExp }> = {
  // `fontSize: 12`, `fontSize: '12.5px'` in a style object.
  inlineFontSize: { files: /\.tsx?$/, pattern: /\bfontSize:\s*['"`]?\d/g },
  // `font-size: 12.5px` (any literal, rem and em included) in a stylesheet.
  cssFontSize: { files: /\.css$/, pattern: /\bfont-size:\s*\d/g },
  hexFallback: { files: /\.(tsx?|css)$/, pattern: /var\(--[\w-]+\s*,\s*#[0-9a-fA-F]{3,8}\s*\)/g },
};

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* sources(p);
    else if (/\.(tsx?|css)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) yield p;
  }
}

function count(): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const file of sources(SRC)) {
    // Comments may quote the bad form to explain the rule.
    const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const rel = relative(SRC, file).split('\\').join('/');
    for (const [rule, { files, pattern }] of Object.entries(RULES)) {
      if (!files.test(file)) continue;
      const n = text.match(pattern)?.length ?? 0;
      if (n) (out[rule] ??= {})[rel] = n;
    }
  }
  return out;
}

describe('design lint', () => {
  const now = count();

  if (process.env.UPDATE_DESIGN_BASELINE) {
    writeFileSync(BASELINE, JSON.stringify(now, null, 2) + '\n');
  }
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as Record<string, Record<string, number>>;

  for (const rule of Object.keys(RULES)) {
    it(`adds no ${rule} beyond the baseline`, () => {
      const over = Object.entries(now[rule] ?? {})
        .filter(([file, n]) => n > (baseline[rule]?.[file] ?? 0))
        .map(([file, n]) => `${file}: ${n} (baseline ${baseline[rule]?.[file] ?? 0})`);
      expect(over, 'Use var(--text-*) for font sizes and a bare var(--token) for colours (DESIGN.md §3, §9)').toEqual([]);
    });
  }
});
