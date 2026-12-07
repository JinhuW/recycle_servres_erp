import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Markup only, no DOM: the probe calls setLang while it renders, which is
// enough to see whether the provider writes the profile.
const { auth } = vi.hoisted(() => ({
  auth: { user: { id: 'u1', language: 'en' } as { id: string; language: string } | null, setLanguage: vi.fn() },
}));
vi.mock('./auth', () => ({ useAuth: () => auth }));
vi.stubGlobal('navigator', { language: 'zh-CN' });
vi.stubGlobal('document', { documentElement: { setAttribute: () => undefined } });

const { LangProvider, useT } = await import('./i18n');

function Probe() {
  const { lang, setLang } = useT();
  setLang('zh');
  return <>{lang}</>;
}

describe('LangProvider on a device-language page (the public shop)', () => {
  beforeEach(() => { auth.setLanguage.mockReset(); });

  it('starts in the device language and never saves it to a signed-in user', () => {
    expect(renderToString(<LangProvider device><Probe /></LangProvider>)).toBe('zh');
    expect(auth.setLanguage).not.toHaveBeenCalled();
  });

  it('still saves a choice to the profile in the staff app', () => {
    renderToString(<LangProvider><Probe /></LangProvider>);
    expect(auth.setLanguage).toHaveBeenCalledWith('zh');
  });
});
