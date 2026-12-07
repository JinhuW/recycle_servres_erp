import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { FbChatTelegramSettingsView } from '@recycle-erp/shared';

// Rendered to markup without a DOM; with no language provider `t` returns its
// key. The fetchers are swapped out so the module graph never reaches lib/api.ts.
vi.mock('../../../../lib/fbChat', async () => {
  const actual = await vi.importActual<typeof import('../../../../lib/fbChat')>('../../../../lib/fbChat');
  const never = () => new Promise(() => undefined);
  return { ...actual, fbChatApi: Object.fromEntries(Object.keys(actual.fbChatApi).map(k => [k, vi.fn(never)])) };
});

import { TelegramSetupForm, telegramApiIdInvalid, telegramDraftOf, telegramWrite } from './TelegramSetup';

const VIEW: FbChatTelegramSettingsView = {
  chatId: '-1001234567', leadChatId: '-1007654321', userIds: ['7', '9'], apiId: 123, apiHashSet: true,
  sessionLast4: 'WXYZ', botTokenLast4: null, mode: 'account', unreadable: false, canStore: true, refusal: null,
  updatedAt: '2026-11-29T00:00:00.000Z',
};
const noop = async () => undefined as never;
const form = (over: Partial<FbChatTelegramSettingsView> = {}) =>
  renderToString(<TelegramSetupForm view={{ ...VIEW, ...over }} onSave={noop} onTest={noop} />);
const inputs = (html: string) => html.match(/<input[^>]*>/g) ?? [];

describe('TelegramSetupForm', () => {
  it('never puts a saved secret in the page: every secret input is an empty password field', () => {
    const html = form({ botTokenLast4: 'K-ab' });
    const secrets = inputs(html).filter((i) => i.includes('type="password"'));
    expect(secrets).toHaveLength(3);
    for (const input of secrets) expect(input).toContain('value=""');
    expect(html).toContain('value="-1001234567"');
    expect(html).toContain('value="7, 9"');
  });

  it('says which secrets are saved and which are to be pasted', () => {
    const html = form();
    expect(html).toContain('fbcs_tgSecretReplace');
    expect(html).toContain('fbcs_tgSecretKept');
    expect(html).toContain('fbcs_tgSecretPaste');
    const empty = form({ sessionLast4: null, apiHashSet: false });
    expect(empty).not.toContain('fbcs_tgSecretReplace');
    expect(empty).not.toContain('fbcs_tgSecretKept');
  });

  it('locks the form on an ERP that will not run the hub', () => {
    const html = form({ refusal: 'copy' });
    expect(html).toContain('fbcs_tgRefusal_copy');
    for (const input of inputs(html)) expect(input).toContain('disabled');
    expect(html.match(/<button[^>]*>/g)!.every((b) => b.includes('disabled'))).toBe(true);
    expect(form()).not.toContain('fbcs_tgRefusal');
  });

  it('says so when secrets cannot be stored or opened', () => {
    const html = form({ canStore: false, unreadable: true });
    expect(html).toContain('fbcs_tgNoKey');
    expect(html).toContain('fbcs_tgUnreadable');
    expect(inputs(html).filter((i) => i.includes('type="password"')).every((i) => i.includes('disabled'))).toBe(true);
    expect(inputs(html).filter((i) => i.includes('type="text"')).some((i) => i.includes('disabled'))).toBe(false);
  });

  it('has nothing to save until something is typed, and no test before a mode is set', () => {
    const buttons = (html: string) => html.match(/<button[^>]*>/g)!;
    expect(buttons(form())[0]).toContain('disabled');
    expect(buttons(form())[1]).not.toContain('disabled');
    expect(buttons(form({ mode: null }))[1]).toContain('disabled');
  });
});

describe('telegramWrite', () => {
  const draft = telegramDraftOf(VIEW);

  it('sends nothing when nothing changed', () => {
    expect(telegramWrite(VIEW, draft)).toEqual({});
    expect(telegramWrite(VIEW, { ...draft, userIds: '7,9 ', chatId: ' -1001234567 ' })).toEqual({});
  });

  it('sends a typed secret alone, so the others stay as stored', () => {
    expect(telegramWrite(VIEW, { ...draft, session: ' new-session ' })).toEqual({ session: 'new-session' });
  });

  it('clears an emptied field with null, and reads the ids as a list', () => {
    expect(telegramWrite(VIEW, { ...draft, leadChatId: '', userIds: '7', apiId: '' }))
      .toEqual({ leadChatId: null, userIds: ['7'], apiId: null });
    expect(telegramWrite(VIEW, { ...draft, userIds: '' })).toEqual({ userIds: [] });
  });

  it('never sends a mistyped api_id, which as null would clear the stored one', () => {
    for (const apiId of ['1234567a', '12 34', '-5', '1.5', '12345678901']) {
      expect(telegramApiIdInvalid({ ...draft, apiId }), apiId).toBe(true);
      expect(telegramWrite(VIEW, { ...draft, apiId })).toEqual({});
    }
    expect(telegramWrite(VIEW, { ...draft, apiId: ' 456 ' })).toEqual({ apiId: 456 });
    expect(telegramApiIdInvalid({ ...draft, apiId: '' })).toBe(false);
  });
});
