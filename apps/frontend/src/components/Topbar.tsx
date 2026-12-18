import { Icon } from './Icon';
import { useT } from '../lib/i18n';
import { useEffectiveUser } from '../lib/tweaks';
import { useHeld } from '../lib/access';
import { hasTour, openWalkthrough } from '../lib/onboarding';
import { isCustomRole, userRoleName } from '../lib/roles';

// Thin top label that prefixes every page with the workspace context.
// Mirrors the design's Topbar (app.jsx:15-25).
export function Topbar() {
  const { t } = useT();
  const user = useEffectiveUser();
  const held = useHeld();
  if (!user) return null;
  const label = isCustomRole(user) ? userRoleName(t, user)
    : user.role === 'manager' ? t('adminWorkspace')
    : user.role === 'ebay' ? t('ebayWorkspace') : t('purchaserWorkspace');
  return (
    <div className="topbar">
      <span className="topbar-label">{label}</span>
      {/* The walkthrough is about submitting purchase orders. */}
      {hasTour(held) && <button
        type="button"
        className="btn ghost sm topbar-guide"
        onClick={openWalkthrough}
        title={t('onbGuideHint')}
        data-tour="guide"
      >
        <Icon name="book" size={13} />
        {t('onbGuide')}
      </button>}
    </div>
  );
}
