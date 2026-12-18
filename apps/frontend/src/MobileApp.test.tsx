import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from './lib/types';

// Markup only, no DOM: which screen the phone shell draws, and whether it says
// that a preview is on.
const { auth, at } = vi.hoisted(() => ({
  auth: { user: null as User | null, loading: false, pendingRoleChoice: false, logout: vi.fn() },
  at: { path: '/' },
}));
vi.mock('./lib/auth', () => ({ useAuth: () => auth }));
vi.mock('./lib/preferences', () => ({ useSavePreference: () => vi.fn(), usePreference: (_k: string, v: unknown) => [v, vi.fn()] }));
vi.mock('./lib/route', async (real) => ({ ...await real<typeof import('./lib/route')>(), useRoute: () => ({ path: at.path }) }));
vi.mock('./pages/Authorize', () => ({ Authorize: () => <div>consent-page</div> }));
vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', { documentElement: { setAttribute: () => undefined }, body: { classList: { contains: () => false } } });
vi.stubGlobal('window', { location: { hash: '', search: '', pathname: '/' }, matchMedia: () => ({ matches: false }), addEventListener: () => undefined });

const { LangProvider } = await import('./lib/i18n');
const { MobileApp } = await import('./MobileApp');
const { Camera } = await import('./pages/Camera');
const { SubmitForm } = await import('./pages/SubmitForm');
const { OrderReview } = await import('./pages/OrderReview');
const show = (el: JSX.Element) => renderToString(<LangProvider>{el}</LangProvider>).replace(/<!-- -->/g, '');
const app = (path: string) => { at.path = path; return show(<MobileApp />); };

const manager: User = {
  id: 'u1', email: 'a@x.io', name: 'Alex', initials: 'A', role: 'manager', team: null, language: 'en',
};
const previewing = (id: string, name: string): User => ({ ...manager, preview: { id, name }, viewAccess: [] });

describe('the phone shell in a preview', () => {
  beforeEach(() => { auth.user = previewing('acc', 'Accountant'); });

  it('names the role, and offers the way out, on every tab', () => {
    for (const path of ['/', '/purchase-orders', '/market', '/inventory', '/profile', '/shipping']) {
      const html = app(path);
      expect([path, html.split('Previewing as Accountant').length - 1]).toEqual([path, 1]);
      expect(html).toContain('Leave preview');
    }
  });

  it('does so on the capture screens too', () => {
    const none = () => undefined;
    const photos = {
      photosFor: () => [], pendingFor: () => [], busy: false,
      onAddFiles: none, onRemovePending: none, onRemoveSaved: none,
    };
    for (const el of [
      <Camera category="RAM" onDetected={none} onClose={none} />,
      <SubmitForm
        category="RAM" detected={null} lineCount={0} editingLineIdx={null} photoCtx={photos}
        onSaveLine={none} onCancel={none} onRescan={none} />,
      <OrderReview lines={[]} onAddItem={none} onEditLine={none} onRemoveLine={none} onSubmit={async () => undefined} onCancel={none} />,
    ]) expect(show(el)).toContain('Previewing as Accountant');
  });

  it('says nothing to a manager in their own view', () => {
    auth.user = manager;
    expect(app('/')).not.toContain('Previewing');
  });
});

describe('connecting an app from a phone', () => {
  it('shows the consent page to a manager previewing the eBay desk', () => {
    auth.user = previewing('ebay', 'eBay operator');
    expect(app('/authorize')).not.toContain('Leave preview');
    expect(app('/')).toContain('Leave preview');
  });

  it('leaves the eBay operator on their one notice', () => {
    auth.user = { ...manager, role: 'ebay' };
    expect(app('/authorize')).toBe(app('/'));
  });
});
