import { describe, expect, it } from 'vitest';
import { I18N } from './i18n';
import zh from './i18n.zh';

// The Leads and Monitors pages are read by managers. What a server admin
// sets (an env var, a scope string, a script) belongs on the server, not in
// the words a not-connected or empty page shows.
const PREFIXES = ['trkNotConnected', 'fleetNotConnected', 'wxEmpty', 'ebayNotConfigured', 'fbcs_tg', 'rlPool', 'rlMine', 'rlNever', 'webSubEmpty', 'fpEmpty'];
// Hover help that names the script on purpose.
const ALLOWED = new Set(['fbcs_tgAccountHow']);
const ENV_NAME = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\bwechat:write\b|\bmemtrade\b/;

describe('monitor copy', () => {
  for (const [lang, dict] of [['en', I18N.en!], ['zh', zh]] as const) {
    it(`names no env var or scope in ${lang}`, () => {
      const bad = Object.entries(dict)
        .filter(([k, v]) => PREFIXES.some(p => k.startsWith(p)) && !ALLOWED.has(k) && ENV_NAME.test(v))
        .map(([k]) => k);
      expect(bad).toEqual([]);
    });
  }
});
