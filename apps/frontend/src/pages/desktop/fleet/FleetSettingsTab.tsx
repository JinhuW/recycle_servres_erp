import { useEffect, useState, type FormEvent } from 'react';
import { FormSkeleton } from '../../../components/Skeleton';
import { handleFetchError, showSuccessToast } from '../../../lib/errorToast';
import { fleetApi, type FleetSettings } from '../../../lib/fleet';
import { useT } from '../../../lib/i18n';
import { fleetTabPath, hrefFor, onLinkClick } from '../../../lib/route';
import { UnavailableCard, useFleetMirror } from './shared';

// ─── Monitors ▸ Facebook ▸ Settings ───────────────────────────────────────────
// Every fleet-wide setting in one place, grouped by what it governs. Each
// applies to the next thing a worker asks for (a task, a claim) and restarts
// nothing. Numbers are kept as typed until Save, which sends only what changed.

/** The numeric settings, in the order each section shows them, with the bounds the backend enforces (fleet/cities.ts). */
export const SETTING_SECTIONS = [
  {
    id: 'ips', title: 'fleetSettingsIps', sub: 'fleetSettingsIpsSub',
    fields: [
      { key: 'max_accounts_per_ip', min: 0, max: 50, hint: 'fleetRuleHint_max_accounts_per_ip' },
      { key: 'max_accounts_per_proxy', min: 1, max: 10 },
    ],
  },
  {
    id: 'searching', title: 'fleetSettingsSearching', sub: 'fleetSettingsSearchingSub',
    fields: [
      { key: 'per_day_default', min: 1, max: 24 },
      { key: 'budget_minutes', min: 1, max: 1440 },
      { key: 'pace_percent', min: 0, max: 100 },
      { key: 'familiar_days', min: 0, max: 90 },
      { key: 'start_fresh_hours', min: 0, max: 48 },
      { key: 'quarantine_hours', min: 0, max: 720 },
      { key: 'quarantine_probe_hours', min: 1, max: 168 },
    ],
  },
  {
    id: 'workers', title: 'fleetSettingsWorkers', sub: 'fleetSettingsWorkersSub',
    fields: [
      { key: 'lease_minutes', min: 1, max: 180 },
      { key: 'task_max_minutes', min: 1, max: 240 },
      { key: 'retention_days', min: 30, max: 730 },
      { key: 'new_account_rest_days', min: 1, max: 30, hint: 'fleetRuleHint_new_account_rest_days' },
    ],
  },
  {
    id: 'engine', title: 'fleetEngineCard', sub: 'fleetSettingsEngineSub',
    fields: [
      { key: 'cloak_max_slots', min: 0, max: 100 },
    ],
  },
] as const satisfies readonly {
  id: string; title: string; sub: string;
  fields: readonly { key: keyof FleetSettings; min: number; max: number; hint?: string }[];
}[];

type NumericKey = (typeof SETTING_SECTIONS)[number]['fields'][number]['key'];
export const SETTING_FIELDS = SETTING_SECTIONS.flatMap(s => s.fields as readonly { key: NumericKey; min: number; max: number }[]);
type Draft = Record<NumericKey, string> & { cloak_enabled: boolean };

const draftOf = (s: FleetSettings): Draft => ({
  ...Object.fromEntries(SETTING_FIELDS.map(f => [f.key, String(s[f.key])])) as Record<NumericKey, string>,
  cloak_enabled: s.cloak_enabled,
});

/** The changed values, or the field that isn't a whole number in its bounds. */
export function settingsPatch(saved: FleetSettings, draft: Draft): { patch: Partial<FleetSettings> } | { bad: NumericKey } {
  const patch: Partial<FleetSettings> = {};
  for (const f of SETTING_FIELDS) {
    const n = Number(draft[f.key]);
    if (draft[f.key].trim() === '' || !Number.isInteger(n) || n < f.min || n > f.max) return { bad: f.key };
    if (n !== saved[f.key]) patch[f.key] = n;
  }
  if (draft.cloak_enabled !== saved.cloak_enabled) patch.cloak_enabled = draft.cloak_enabled;
  return { patch };
}

export function FleetSettingsTab() {
  const [saved, setSaved] = useState<FleetSettings | 'failed' | null>(null);
  const { t } = useT();
  useEffect(() => {
    let live = true;
    fleetApi.settings().then(s => { if (live) setSaved(s); }).catch(() => { if (live) setSaved('failed'); });
    return () => { live = false; };
  }, []);
  if (saved === 'failed') return <UnavailableCard text={t('fleetRulesFailed')} />;
  if (saved === null) return <FormSkeleton fields={8} />;
  return <SettingsForm saved={saved} onSaved={setSaved} />;
}

export function SettingsForm({ saved, onSaved }: { saved: FleetSettings; onSaved: (s: FleetSettings) => void }) {
  const { t } = useT();
  const mirror = useFleetMirror();
  const [draft, setDraft] = useState<Draft>(() => draftOf(saved));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const check = settingsPatch(saved, draft);
  const dirty = 'bad' in check || Object.keys(check.patch).length > 0;
  const set = (k: NumericKey, v: string) => { setDraft(d => ({ ...d, [k]: v })); setProblem(null); };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || mirror) return;
    if ('bad' in check) {
      const f = SETTING_FIELDS.find(x => x.key === check.bad)!;
      setProblem(t('fleetSettingsBad', { field: t(`fleetRule_${f.key}`), min: f.min, max: f.max }));
      return;
    }
    if (!Object.keys(check.patch).length) return;
    setBusy(true);
    try {
      const next = await fleetApi.saveSettings(check.patch);
      onSaved(next);
      setDraft(draftOf(next));
      showSuccessToast(t('fleetSettingsSaved'));
    } catch (err) {
      handleFetchError(err);
    } finally {
      setBusy(false);
    }
  };

  const proxiesTab = fleetTabPath('proxies');
  return (
    <form className="fp-pool fleet-settings" onSubmit={submit}>
      <div className="fleet-tab-head">
        <p className="fleet-lede">{t('fleetSettingsLede')}</p>
      </div>
      {SETTING_SECTIONS.map(section => (
        <section key={section.id} id={`fleet-settings-${section.id}`} className="card fleet-card fleet-settings-section" aria-label={t(section.title)}>
          <div className="card-head">
            <div>
              <div className="card-title">{t(section.title)}</div>
              <div className="card-sub">{t(section.sub)}</div>
            </div>
            {section.id === 'ips' && (
              <a className="btn sm" href={hrefFor(proxiesTab)} onClick={onLinkClick(proxiesTab)}>{t('fleetSettingsSeeProxies')}</a>
            )}
          </div>
          <dl className="fleet-rules fleet-settings-fields">
            {section.id === 'engine' && <>
              <dt>{t('fleetEngineCloak')}</dt>
              <dd>
                <button type="button" role="switch" aria-checked={draft.cloak_enabled} className={`fleet-switch${draft.cloak_enabled ? ' on' : ''}`}
                  onClick={() => setDraft(d => ({ ...d, cloak_enabled: !d.cloak_enabled }))} disabled={busy || mirror}
                  title={t(draft.cloak_enabled ? 'fleetEngineCloakOnHint' : 'fleetEngineCloakOffHint')}>
                  <i /><span>{t(draft.cloak_enabled ? 'fleetEngineCloakOn' : 'fleetEngineCloakOff')}</span>
                </button>
              </dd>
            </>}
            {section.fields.map(f => (
              <div key={f.key} className="fleet-settings-field">
                <dt><label htmlFor={`fleet-setting-${f.key}`}>{t(`fleetRule_${f.key}`)}</label></dt>
                <dd>
                  <input id={`fleet-setting-${f.key}`} className="input fleet-rule-input" type="number" min={f.min} max={f.max} step={1}
                    value={draft[f.key]} onChange={e => set(f.key, e.target.value)} disabled={busy || mirror}
                    aria-invalid={'bad' in check && check.bad === f.key} />
                  {' '}{t(`fleetRuleUnit_${f.key}`)}
                  {'hint' in f && <p className="fp-muted fleet-settings-hint">{t(f.hint)}</p>}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {!mirror && (
        <div className="fleet-settings-bar">
          {problem && <span role="alert" className="fp-warn">{problem}</span>}
          {!problem && <span className="fp-muted">{dirty ? t('fleetSettingsUnsaved') : t('fleetSettingsUpToDate')}</span>}
          <button type="button" className="btn" onClick={() => { setDraft(draftOf(saved)); setProblem(null); }} disabled={busy || !dirty}>
            {t('fleetSettingsDiscard')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !dirty}>{t('fleetSettingsSave')}</button>
        </div>
      )}
    </form>
  );
}
