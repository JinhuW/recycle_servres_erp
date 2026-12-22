import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../lib/types';

// Markup only, no DOM.
const { auth } = vi.hoisted(() => ({ auth: { user: null as User | null, setLanguage: vi.fn(), confirmRoleChoice: vi.fn() } }));
vi.mock('../lib/auth', () => ({ useAuth: () => auth }));
vi.mock('../lib/preferences', () => ({ useSavePreference: () => vi.fn(), usePreference: (_k: string, v: unknown) => [v, vi.fn()] }));
vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', { documentElement: { setAttribute: () => undefined } });

const { LangProvider } = await import('../lib/i18n');
const { RolePreviewBanner } = await import('./RolePreviewBanner');
const { RolePicker } = await import('../pages/RolePicker');
const { RolePreviewSelect } = await import('./RolePreviewSelect');
const show = (el: JSX.Element) => renderToString(<LangProvider>{el}</LangProvider>).replace(/<!-- -->/g, '');

const manager: User = {
  id: 'u1', email: 'a@x.io', name: 'Alex', initials: 'A', role: 'manager', team: null, language: 'en',
};

describe('a previewing manager', () => {
  beforeEach(() => { auth.user = { ...manager, preview: { id: 'acc', name: 'Accountant' }, viewAccess: [] }; });

  it('is told which role it is, and can leave', () => {
    const html = show(<RolePreviewBanner />);
    expect(html).toContain('Accountant');
    expect(html).toContain('Leave preview');
  });

  it('is offered Manager and the previewed role by the picker before any list loads', () => {
    for (const variant of ['desktop', 'mobile'] as const) {
      const html = show(<RolePicker variant={variant} />);
      expect(html).toContain('Continue as Manager');
      expect(html).toContain('Continue as Accountant');
    }
  });

  it('is told by the select that other roles are missing from it', () => {
    expect(show(<RolePreviewSelect />)).toContain('Leave the preview to choose from every role.');
  });

  it('sees no banner once out of it', () => {
    auth.user = { ...manager, preview: null };
    expect(show(<RolePreviewBanner />)).toBe('');
    expect(show(<RolePreviewSelect />)).not.toContain('Leave the preview');
  });
});
