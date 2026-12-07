import { lazy, Suspense, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DevEnvBar } from './components/DevEnvBar';
import { LangProvider, useT } from './lib/i18n';
import { useAuth } from './lib/auth';
import { PHONE_BREAKPOINT } from './lib/viewport';
import { DiscardConfirmHost, confirmDiscard } from './lib/unsavedGuard';
import { shopTokenFromPath } from './lib/shop';

// desktop.css stays here despite the name: it owns the shared modal and card
// layer the phone shell renders too, so it is the main stylesheet rather than
// a desktop-only one.
import './styles/desktop.css';

// They carry pwa.css with them. The install prompt and the service-worker
// update toast are phone-only.
const PwaInstallPrompt = lazy(() =>
  import('./components/PwaInstallPrompt').then(m => ({ default: m.PwaInstallPrompt })));
const PwaUpdateToast = lazy(() =>
  import('./components/PwaUpdateToast').then(m => ({ default: m.PwaUpdateToast })));
// The desktop shell's counterpart: no service worker there to announce a deploy.
const BundleUpdateToast = lazy(() =>
  import('./components/PwaUpdateToast').then(m => ({ default: m.BundleUpdateToast })));

const ShopApp = lazy(() => import('./ShopApp').then(m => ({ default: m.ShopApp })));
const DesktopApp = lazy(() => import('./DesktopApp').then(m => ({ default: m.DesktopApp })));
const MobileApp  = lazy(() => import('./MobileApp').then(m => ({ default: m.MobileApp })));

// The shell is chosen once, when the page loads. It used to follow every
// resize: dragging a window narrow, rotating a tablet or opening devtools
// unmounted one shell for the other, and an edit in progress went with it. Now
// a window that no longer fits its shell only offers the switch.
const phoneWidth = () => typeof window !== 'undefined' && window.innerWidth < PHONE_BREAKPOINT;

function useShell() {
  const [isPhone, setIsPhone] = useState(phoneWidth);
  const [fitsPhone, setFitsPhone] = useState(isPhone);
  useEffect(() => {
    const onResize = () => setFitsPhone(phoneWidth());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const switchShell = async () => {
    if (await confirmDiscard()) setIsPhone(fitsPhone);
  };
  return { isPhone, mismatch: isPhone !== fitsPhone, fitsPhone, switchShell };
}

function LayoutSwitch({ toPhone, onSwitch }: { toPhone: boolean; onSwitch: () => void }) {
  const { t } = useT();
  return (
    <button type="button" className="btn layout-switch" onClick={onSwitch}>
      {t(toPhone ? 'switchToPhoneLayout' : 'switchToDesktopLayout')}
    </button>
  );
}

export default function App() {
  // The public buyer catalog: no login, no staff shell, no install prompt.
  const shopToken = shopTokenFromPath(window.location.pathname);
  if (shopToken) {
    return (
      <LangProvider device>
        <ErrorBoundary>
          <Suspense fallback={<div className="app-loading" />}>
            <ShopApp token={shopToken} />
          </Suspense>
        </ErrorBoundary>
      </LangProvider>
    );
  }
  return <StaffApp />;
}

function StaffApp() {
  const { isPhone, mismatch, fitsPhone, switchShell } = useShell();
  // The shell is remounted whenever the signed-in identity changes. Its
  // state — the PO open in the editor, a phone capture in progress, loaded
  // notifications — used to live above the login gate, so a manager's PO
  // stayed in memory through a logout and rendered, private notes included,
  // for whoever signed in next under the same URL, before any GET of their
  // own. A fresh mount starts with nothing and fetches under the new session;
  // a reply to the old instance's in-flight request lands on an unmounted
  // component and is dropped.
  const { user } = useAuth();
  const shellKey = user?.id ?? 'anon';
  return (
    <LangProvider>
      <DevEnvBar />
      <ErrorBoundary>
        <Suspense fallback={<div className="app-loading" />}>
          {isPhone ? <MobileApp key={shellKey} /> : <DesktopApp key={shellKey} />}
        </Suspense>
        <DiscardConfirmHost />
        {mismatch && <LayoutSwitch toPhone={fitsPhone} onSwitch={() => { void switchShell(); }} />}
      </ErrorBoundary>
      {/* Its own boundary: a toast chunk that fails to load is otherwise an
          error no boundary catches, and React unmounts the whole root — a
          blank page where the shell's Reload card should be. */}
      <ErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          {isPhone ? (
            <>
              <PwaInstallPrompt />
              <PwaUpdateToast />
            </>
          ) : <BundleUpdateToast />}
        </Suspense>
      </ErrorBoundary>
    </LangProvider>
  );
}
