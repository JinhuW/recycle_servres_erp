import { useEffect } from 'react';
import { useT } from '../lib/i18n';
import { Icon } from './Icon';

// The dev deployment's database is replaced by a scrubbed copy of prod every
// night (deploy/railway-sync), and the site looks identical to prod, so
// anything entered there by mistake is silently lost the next morning.
const isDevHost = () =>
  typeof window !== 'undefined' && window.location.hostname.startsWith('inventory-dev.');

export function DevEnvBar() {
  const { t } = useT();
  const show = isDevHost();
  // The body class sets --env-bar-h, which both shells subtract from their
  // full-viewport heights so the fixed bar covers nothing.
  useEffect(() => {
    if (!show) return;
    document.body.classList.add('env-dev');
    return () => { document.body.classList.remove('env-dev'); };
  }, [show]);
  if (!show) return null;
  return (
    <div className="env-dev-bar" role="alert">
      <Icon name="alert" size={13} />
      <span><strong>{t('devEnvBarTitle')}</strong> {t('devEnvBarBody')}</span>
    </div>
  );
}
