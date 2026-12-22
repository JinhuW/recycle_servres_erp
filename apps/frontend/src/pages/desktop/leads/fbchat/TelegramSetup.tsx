import { useState } from 'react';
import type {
  FbChatTelegramSettingsView, FbChatTelegramSettingsWrite, FbChatTelegramTestAnswer,
} from '@recycle-erp/shared';
import { fbChatApi, usePolled } from '../../../../lib/fbChat';
import { useT } from '../../../../lib/i18n';

// The hub's Telegram setup: the group, where lead alerts go, who may reply,
// and the account or bot it posts as. A secret is typed in and never shown
// again: the server sends only its last four characters.

// Another manager's save shows up within this long.
const SETTINGS_POLL_MS = 60_000;

export type TelegramDraft = {
  chatId: string; leadChatId: string; userIds: string; apiId: string; apiHash: string; session: string; botToken: string;
};

export const telegramDraftOf = (v: FbChatTelegramSettingsView): TelegramDraft => ({
  chatId: v.chatId ?? '', leadChatId: v.leadChatId ?? '', userIds: v.userIds.join(', '),
  apiId: v.apiId === null ? '' : String(v.apiId), apiHash: '', session: '', botToken: '',
});

/**
 * An api_id that is not one: typed but not digits. It is never sent, since
 * the only other thing it could be sent as, null, clears the stored one.
 */
export const telegramApiIdInvalid = (d: TelegramDraft): boolean => {
  const v = d.apiId.trim();
  return v !== '' && !/^\d{1,10}$/.test(v);
};

/** Only what changed: a secret left blank is not sent, so the stored one stays. */
export function telegramWrite(v: FbChatTelegramSettingsView, d: TelegramDraft): FbChatTelegramSettingsWrite {
  const w: FbChatTelegramSettingsWrite = {};
  if (d.chatId.trim() !== (v.chatId ?? '')) w.chatId = d.chatId.trim() || null;
  if (d.leadChatId.trim() !== (v.leadChatId ?? '')) w.leadChatId = d.leadChatId.trim() || null;
  const ids = d.userIds.split(',').map((s) => s.trim()).filter(Boolean);
  if (ids.join(',') !== v.userIds.join(',')) w.userIds = ids;
  if (d.apiId.trim() !== (v.apiId === null ? '' : String(v.apiId)) && !telegramApiIdInvalid(d)) {
    w.apiId = d.apiId.trim() ? Number(d.apiId.trim()) : null;
  }
  if (d.apiHash.trim()) w.apiHash = d.apiHash.trim();
  if (d.session.trim()) w.session = d.session.trim();
  if (d.botToken.trim()) w.botToken = d.botToken.trim();
  return w;
}

export function TelegramSetupForm({ view, onSave, onTest }: {
  view: FbChatTelegramSettingsView;
  onSave: (write: FbChatTelegramSettingsWrite) => Promise<void>;
  onTest: () => Promise<FbChatTelegramTestAnswer>;
}) {
  const { t } = useT();
  const [draft, setDraft] = useState(() => telegramDraftOf(view));
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<FbChatTelegramTestAnswer | null>(null);
  const write = telegramWrite(view, draft);
  const apiIdInvalid = telegramApiIdInvalid(draft);
  const locked = view.refusal !== null || busy !== null;

  const field = (k: keyof TelegramDraft, label: string, opts: { secret?: boolean; placeholder?: string; help?: string } = {}) => (
    <label className="fbcs-tgf">
      <small>{label}</small>
      <input
        className="input mono" type={opts.secret ? 'password' : 'text'} autoComplete="off"
        value={draft[k]} placeholder={opts.placeholder} disabled={locked || (opts.secret === true && !view.canStore)}
        onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
      />
      {opts.help && <p>{opts.help}</p>}
    </label>
  );
  const secretHint = (last4: string | null) => (last4 ? t('fbcs_tgSecretReplace', { last4 }) : t('fbcs_tgSecretPaste'));
  const run = async (kind: 'save' | 'test') => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'save') {
        setTest(null);
        await onSave(write);
        setDraft((d) => ({ ...d, apiHash: '', session: '', botToken: '' }));
      } else {
        setTest(await onTest());
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="card fbcs-tgsetup">
      {view.refusal && <div className="help rt-help-invalid" role="alert">{t(`fbcs_tgRefusal_${view.refusal}`)}</div>}
      {view.unreadable && <div className="help rt-help-invalid">{t('fbcs_tgUnreadable')}</div>}
      {!view.canStore && <div className="help rt-help-invalid">{t('fbcs_tgNoKey')}</div>}
      <div className="fbcs-tggrid">
        {field('chatId', t('fbcs_tgGroupId'), { placeholder: '-100…', help: t('fbcs_tgGroupIdSub') })}
        {field('leadChatId', t('fbcs_tgLeadChat'), { help: t('fbcs_tgLeadChatSub') })}
        {field('userIds', t('fbcs_tgUserIds'), { help: t('fbcs_tgUserIdsSub') })}
      </div>
      <h4>{t('fbcs_tgAccount')}</h4>
      <p className="fbcs-tghint" title={t('fbcs_tgAccountHow')}>{t('fbcs_tgAccountSub')}</p>
      <div className="fbcs-tggrid">
        {field('apiId', t('fbcs_tgApiId'), { help: apiIdInvalid ? t('fbcs_tgApiIdInvalid') : t('fbcs_tgApiIdSub') })}
        {field('apiHash', t('fbcs_tgApiHash'), { secret: true, placeholder: view.apiHashSet ? t('fbcs_tgSecretKept') : t('fbcs_tgSecretPaste') })}
        {field('session', t('fbcs_tgSession'), { secret: true, placeholder: secretHint(view.sessionLast4), help: t('fbcs_tgSessionSub') })}
      </div>
      <h4>{t('fbcs_tgBotMode')}</h4>
      <div className="fbcs-tggrid">
        {field('botToken', t('fbcs_tgBotToken'), { secret: true, placeholder: secretHint(view.botTokenLast4), help: t('fbcs_tgBotTokenSub') })}
      </div>
      {error && <div className="help rt-help-invalid" role="alert">{error}</div>}
      <div className="fbcs-tgactions">
        <button className="btn primary" disabled={locked || apiIdInvalid || Object.keys(write).length === 0} onClick={() => void run('save')}>
          {busy === 'save' ? t('fbcs_tgSaving') : t('save')}
        </button>
        <button className="btn" disabled={busy !== null || view.mode === null || view.refusal !== null} onClick={() => void run('test')}>
          {busy === 'test' ? t('fbcs_tgTesting') : t('fbcs_tgTest')}
        </button>
        {test && (
          <span className="fbcs-tgtest" role="status">
            {t('fbcs_tgTestGroup')}: {test.group === null ? '✓' : test.group}
            {test.leads !== undefined && <> · {t('fbcs_tgTestLeads')}: {test.leads === null ? '✓' : test.leads}</>}
          </span>
        )}
      </div>
    </div>
  );
}

/** Loads the setup and saves it. `onChanged` runs after a save, so the status beside it is read again. */
export function TelegramSetup({ onChanged }: { onChanged: () => void }) {
  const settings = usePolled(fbChatApi.telegramSettings, SETTINGS_POLL_MS);
  if (!settings.data) return null;
  const save = async (write: FbChatTelegramSettingsWrite) => {
    try {
      await fbChatApi.saveTelegramSettings(write);
    } finally {
      await settings.reload();
      onChanged();
    }
  };
  // Keyed on the save: one made here or by another manager starts the draft over.
  return <TelegramSetupForm key={settings.data.updatedAt} view={settings.data} onSave={save} onTest={fbChatApi.testTelegram} />;
}
