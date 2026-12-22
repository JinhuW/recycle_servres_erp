import { useEffect, useState } from 'react';
import { useT } from '../../../lib/i18n';
import { api } from '../../../lib/api';
import { handleFetchError } from '../../../lib/errorToast';
import { Toggle } from './_shared';
import { isModelRef } from '@recycle-erp/shared';
import { ProviderModelSelect } from '../../../components/ProviderModelSelect';
import { READS_IMAGES } from '../../../lib/aiModels';
import type { Lang } from '../../../lib/types';

// ─── Language radio (used inside the General tab) ─────────────────────────────
// Two-button design: ring + radio dot, native-language label, short sub, EN/ZH chip.
// Reads/writes through the i18n context: it is the viewer's own language,
// saved on their profile, not the workspace's.
function SettingsLanguageRadio({ onSaved }: { onSaved?: () => void }) {
  const { lang, setLang, t } = useT();
  const opts: { v: Lang; label: string; sub: string }[] = [
    { v: 'en', label: 'English',   sub: t('genLangEnSub') },
    { v: 'zh', label: '简体中文', sub: t('genLangZhSub') },
  ];
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 4 }}>
      {opts.map(o => {
        const active = lang === o.v;
        return (
          <button
            key={o.v}
            type="button"
            onClick={() => { if (!active) { setLang(o.v); onSaved?.(); } }}
            aria-pressed={active}
            style={{
              textAlign: 'left', padding: '12px 14px', borderRadius: 10,
              border: '1.5px solid ' + (active ? 'var(--accent)' : 'var(--border)'),
              background: active ? 'var(--accent-soft)' : 'var(--bg-elev)',
              color: 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit',
              display: 'flex', alignItems: 'center', gap: 12,
              transition: 'border-color 0.12s, background 0.12s',
            }}
          >
            <span style={{
              width: 18, height: 18, borderRadius: '50%',
              border: '2px solid ' + (active ? 'var(--accent)' : 'var(--border)'),
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              flexShrink: 0,
            }}>
              {active && <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--accent)' }} />}
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{o.label}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fg-subtle)', marginTop: 1 }}>{o.sub}</div>
            </span>
            <span className="mono" style={{
              fontSize: 10.5, fontWeight: 600, padding: '2px 7px', borderRadius: 4,
              background: active ? 'var(--accent)' : 'var(--bg-soft)',
              color: active ? 'white' : 'var(--fg-subtle)',
              border: '1px solid ' + (active ? 'var(--accent)' : 'var(--border)'),
            }}>{o.v.toUpperCase()}</span>
          </button>
        );
      })}
    </div>
  );
}

// ─── General ──────────────────────────────────────────────────────────────────
// Workspace identity, locale and the PO AI review — server-backed via
// /api/workspace (migration 0016). One way to save: each field saves when it
// is changed (a text field when it is left) and a toast says so. Language
// persists separately through the i18n context's setLang.
//
// The notification switches, Auto-update FX and the fiscal year start are
// stored by the server but nothing reads them yet, so they are not offered
// until they do something.
const WS_FIELD_KEY = {
  workspace: 'workspace_name', domain: 'domain', currency: 'currency', timezone: 'timezone',
} as const;

type AiReviewSetting = { enabled: boolean; webLookup: boolean; maxCostPerPoUsd: number; model: string | null };
const AI_REVIEW_DEFAULT: AiReviewSetting = { enabled: false, webLookup: true, maxCostPerPoUsd: 0.5, model: null };

export function GeneralPanel({ showToast }: { showToast?: (msg: string) => void }) {
  const { t } = useT();
  const [data, setData] = useState({
    workspace: 'Recycle Servers',
    domain: 'recycleservers.io',
    currency: 'USD',
    timezone: 'America/Los_Angeles',
    aiReview: AI_REVIEW_DEFAULT,
  });
  type GeneralData = typeof data;

  const reload = () =>
    api.get<{ settings: Record<string, unknown> }>('/api/workspace')
      .then(({ settings: s }) => setData(d => ({
        workspace:   typeof s.workspace_name === 'string' ? s.workspace_name : d.workspace,
        domain:      typeof s.domain         === 'string' ? s.domain         : d.domain,
        currency:    typeof s.currency       === 'string' ? s.currency       : d.currency,
        timezone:    typeof s.timezone       === 'string' ? s.timezone       : d.timezone,
        aiReview: s.po_ai_review && typeof s.po_ai_review === 'object'
          ? { ...AI_REVIEW_DEFAULT, ...(s.po_ai_review as Partial<AiReviewSetting>) }
          : d.aiReview,
      })))
      .catch(handleFetchError);
  useEffect(() => { reload(); }, []);

  const persist = (body: Record<string, unknown>) =>
    api.patch('/api/workspace', body).then(() => showToast?.(t('savedShort')), err => {
      handleFetchError(err);
      reload();
    });

  const upd = <K extends keyof GeneralData>(k: K, v: GeneralData[K]) =>
    setData(d => ({ ...d, [k]: v }));
  // Persist a top-level field by its server key (used for selects/toggles and
  // text-field onBlur).
  const save = <K extends keyof typeof WS_FIELD_KEY>(k: K, v: GeneralData[K]) =>
    persist({ [WS_FIELD_KEY[k]]: v });
  // A text field saves when it is left, and only if it changed: tabbing
  // through the form must not toast "Saved" for nothing.
  const [loaded, setLoaded] = useState<Record<string, string>>({});
  const saveText = (k: 'workspace' | 'domain') => {
    if (loaded[k] === data[k]) return;
    setLoaded(l => ({ ...l, [k]: data[k] }));
    save(k, data[k]);
  };

  // The cap is typed as text and read on blur: a number input reports '' for
  // a half-typed '.5', and storing that as 0 would rewrite the field mid-entry.
  const [capDraft, setCapDraft] = useState<string | null>(null);

  // The server stores the whole object, so every change sends all of it.
  const [modelDraft, setModelDraft] = useState<string | null>(null);
  const updAi = (patch: Partial<AiReviewSetting>, persistNow = true) => {
    const next = { ...data.aiReview, ...patch };
    setData(d => ({ ...d, aiReview: next }));
    if (persistNow) persist({ po_ai_review: next });
  };

  // The model also takes a typed id, so it saves when focus leaves the
  // picker, as a text field does, never per keystroke.
  const commitModel = () => {
    if (modelDraft === null) return;
    if (modelDraft !== '' && !isModelRef(modelDraft)) return;
    if ((modelDraft || null) !== data.aiReview.model) updAi({ model: modelDraft || null });
    setModelDraft(null);
  };

  return (
    <>
      <div className="settings-header">
        <div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, letterSpacing: '-0.01em' }}>{t('settingsNavGeneral')}</h2>
          <div style={{ fontSize: 13, color: 'var(--fg-subtle)', marginTop: 3 }}>
            {t('genPanelSub')}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><div><div className="card-title">{t('workspace')}</div></div></div>
        <div className="card-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <div className="field">
            <label className="label">{t('genWorkspaceName')}</label>
            <input className="input" value={data.workspace} onChange={e => upd('workspace', e.target.value)}
                   onFocus={() => setLoaded(l => ({ ...l, workspace: data.workspace }))} onBlur={() => saveText('workspace')} />
          </div>
          <div className="field">
            <label className="label">{t('genEmailDomain')}</label>
            <input className="input mono" value={data.domain} onChange={e => upd('domain', e.target.value)}
                   onFocus={() => setLoaded(l => ({ ...l, domain: data.domain }))} onBlur={() => saveText('domain')} />
            <div className="help">{t('genEmailDomainHelp')}</div>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 'var(--gap)' }}>
        <div className="card-head">
          <div>
            <div className="card-title">{t('genLocaleFinance')}</div>
            <div className="card-sub">{t('genLocaleFinanceSub')}</div>
          </div>
        </div>
        <div className="card-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <div className="field">
            <label className="label">{t('genReportingCurrency')}</label>
            <select className="select" value={data.currency} onChange={e => { upd('currency', e.target.value); save('currency', e.target.value); }}>
              <option>USD</option><option>EUR</option><option>GBP</option><option>HKD</option><option>SGD</option>
            </select>
          </div>
          <div className="field">
            <label className="label">{t('genDefaultTimezone')}</label>
            <select className="select mono" value={data.timezone} onChange={e => { upd('timezone', e.target.value); save('timezone', e.target.value); }}>
              <option>America/Los_Angeles</option><option>America/New_York</option><option>Europe/Amsterdam</option><option>Asia/Hong_Kong</option>
            </select>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 'var(--gap)' }}>
        <div className="card-head">
          <div>
            <div className="card-title">{t('genDisplayLanguage')}</div>
            <div className="card-sub">{t('genLanguageSub')}</div>
          </div>
        </div>
        <div className="card-body">
          <SettingsLanguageRadio onSaved={() => showToast?.(t('savedShort'))} />
        </div>
      </div>

      <div className="card" style={{ marginTop: 'var(--gap)' }}>
        <div className="card-head">
          <div>
            <div className="card-title">{t('aiRevSettingsTitle')}</div>
            <div className="card-sub">{t('aiRevSettingsSub')}</div>
          </div>
        </div>
        <div className="card-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          {([
            ['enabled', t('aiRevSettingsEnabled'), t('aiRevSettingsEnabledSub')],
            ['webLookup', t('aiRevSettingsWeb'), t('aiRevSettingsWebSub')],
          ] as const).map(([k, title, sub]) => (
            <div key={k} className="toggle-row" style={{ gridColumn: '1 / -1' }}>
              <span>
                <strong style={{ fontSize: 13 }}>{title}</strong>
                <div style={{ fontSize: 12, color: 'var(--fg-subtle)', marginTop: 2 }}>{sub}</div>
              </span>
              <Toggle checked={data.aiReview[k]} onChange={v => updAi({ [k]: v })} />
            </div>
          ))}
          <div className="field">
            <label className="label">{t('aiRevSettingsCap')}</label>
            <input
              className="input mono" type="number" min={0.05} max={10} step={0.05}
              value={capDraft ?? data.aiReview.maxCostPerPoUsd}
              onChange={e => setCapDraft(e.target.value)}
              onBlur={() => {
                if (capDraft === null) return;
                const v = Number(capDraft);
                setCapDraft(null);
                if (capDraft.trim() !== '' && v > 0 && v <= 10) updAi({ maxCostPerPoUsd: v });
              }}
            />
          </div>
          <div className="field">
            <label className="label">{t('aiRevSettingsModel')}</label>
            <div onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) commitModel(); }}>
              <div>
                {/* The review rereads label photos, so only models that see images. */}
                <ProviderModelSelect
                  id="ai-review-model"
                  filter={READS_IMAGES}
                  value={modelDraft ?? data.aiReview.model ?? ''}
                  defaultLabel={t('aiUseDefaultModel', { model: t('aiModelsNavShort') })}
                  invalid={modelDraft !== null && modelDraft !== '' && !isModelRef(modelDraft)}
                  onChange={setModelDraft}
                />
              </div>
            </div>
            <div className="help">{t('aiRevSettingsModelHelp')}</div>
          </div>
        </div>
      </div>
    </>
  );
}
