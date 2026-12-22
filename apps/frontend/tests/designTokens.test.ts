import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

// The cascade rules in tokens.css that page styles depend on. main.tsx imports
// App (and with it desktop.css) before tokens.css, so tokens.css wins every tie
// on source order; these pin the places where that has bitten.
const STYLES = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'styles');
const tokens = readFileSync(join(STYLES, 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const desktop = readFileSync(join(STYLES, 'desktop.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function token(name: string): string {
  const m = new RegExp(`${name}:\\s*([^;]+);`).exec(tokens);
  if (!m) throw new Error(`no ${name}`);
  return m[1].trim();
}

function rule(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no rule ${selector}`);
  return m[1];
}

// WCAG relative luminance of an `oklch(L C H)` token (or #ffffff).
function luminance(value: string): number {
  if (value === '#ffffff') return 1;
  const m = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value);
  if (!m) throw new Error(`unparsed colour ${value}`);
  const [L, C, H] = m.slice(1).map(Number);
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s,
  ].map((v) => Math.min(1, Math.max(0, v)));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrast(x: string, y: string): number {
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

describe('design tokens cascade', () => {
  it('keeps the variant hovers at the variant weight so page hovers win', () => {
    for (const v of ['primary', 'accent', 'ghost']) {
      expect(tokens).toContain(`.btn.${v}:where(:hover:not(:disabled))`);
      expect(tokens).not.toContain(`.btn.${v}:hover`);
    }
  });

  it('declares the button focus ring after every variant rule', () => {
    const focus = tokens.indexOf('.btn:focus-visible');
    for (const v of ['.btn.primary', '.btn.accent', '.btn.ghost:where(']) {
      expect(tokens.lastIndexOf(v)).toBeLessThan(focus);
    }
  });

  it('draws a keyboard focus ring of at least 3:1 on every surface', () => {
    const ring = token('--focus-ring');
    expect(ring).toBe('0 0 0 2px var(--bg-elev), 0 0 0 4px var(--accent-strong)');
    const accent = token('--accent-strong');
    for (const surface of ['--bg-elev', '--bg', '--bg-soft']) {
      expect(contrast(accent, token(surface))).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the small grey text readable, 4.5:1 on every surface', () => {
    for (const surface of ['--bg-elev', '--bg', '--bg-soft']) {
      expect(contrast(token('--fg-subtle'), token(surface))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('casts the bottom-sheet shadow upward', () => {
    expect(token('--shadow-sheet')).toMatch(/^0 -\d+px/);
  });

  it('keeps page sizes that must beat .btn paired with it', () => {
    expect(rule(desktop, '.btn.pk-printer-btn')).toMatch(/min-height:\s*44px/);
    expect(rule(tokens, '.btn.icon.sm')).toMatch(/min-height:\s*0/);
  });

  it('caps the settings search at rest, not only on focus', () => {
    expect(rule(desktop, '.settings-search')).toMatch(/max-width:\s*100%/);
  });
});
