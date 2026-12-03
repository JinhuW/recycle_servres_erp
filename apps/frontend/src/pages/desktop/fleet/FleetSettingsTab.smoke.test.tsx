import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The Settings tab's form rendered without a DOM; `t` returns its key.
vi.mock('../../../lib/fleet', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/fleet')>('../../../lib/fleet');
  const never = () => new Promise(() => undefined);
  return { ...actual, fleetApi: Object.fromEntries(Object.keys(actual.fleetApi).map(k => [k, vi.fn(never)])) };
});
vi.mock('../../../lib/errorToast', () => ({ handleFetchError: vi.fn(), showSuccessToast: vi.fn(), showWarnToast: vi.fn() }));

const { SETTINGS } = await import('./fixtures');
const { SETTING_FIELDS, SettingsForm, settingsPatch } = await import('./FleetSettingsTab');

const draft = (over: Record<string, string | boolean> = {}) => ({
  ...Object.fromEntries(SETTING_FIELDS.map(f => [f.key, String(SETTINGS[f.key])])),
  cloak_enabled: SETTINGS.cloak_enabled, ...over,
}) as Parameters<typeof settingsPatch>[1];

describe('the fleet Settings tab', () => {
  it('holds every fleet setting, the per-IP limit first with its explanation', () => {
    const html = renderToString(<SettingsForm saved={SETTINGS} onSaved={() => undefined} />);
    expect(html.indexOf('fleetRule_max_accounts_per_ip')).toBeLessThan(html.indexOf('fleetRule_max_accounts_per_proxy'));
    expect(html).toContain('fleetRuleHint_max_accounts_per_ip');
    expect(html).toContain('href="#/fleet/proxies"');
    for (const k of ['per_day_default', 'budget_minutes', 'lease_minutes', 'task_max_minutes', 'familiar_days', 'start_fresh_hours',
      'quarantine_hours', 'quarantine_probe_hours', 'retention_days', 'pace_percent', 'cloak_max_slots']) {
      expect(html).toContain(`fleetRule_${k}`);
    }
    expect(html).toContain('role="switch"');
    expect(html).toContain('fleetSettingsUpToDate');
  });

  it('sends only what changed, and refuses a value out of bounds', () => {
    expect(settingsPatch(SETTINGS, draft())).toEqual({ patch: {} });
    expect(settingsPatch(SETTINGS, draft({ max_accounts_per_ip: '5', cloak_enabled: true })))
      .toEqual({ patch: { max_accounts_per_ip: 5, cloak_enabled: true } });
    expect(settingsPatch(SETTINGS, draft({ max_accounts_per_ip: '0' }))).toEqual({ patch: { max_accounts_per_ip: 0 } });
    expect(settingsPatch(SETTINGS, draft({ max_accounts_per_ip: '51' }))).toEqual({ bad: 'max_accounts_per_ip' });
    expect(settingsPatch(SETTINGS, draft({ lease_minutes: '' }))).toEqual({ bad: 'lease_minutes' });
    expect(settingsPatch(SETTINGS, draft({ retention_days: '2.5' }))).toEqual({ bad: 'retention_days' });
  });
});
