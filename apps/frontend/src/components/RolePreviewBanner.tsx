import { useState } from 'react';
import { useAuth } from '../lib/auth';
import { useT } from '../lib/i18n';
import { useSwitchPreview } from '../lib/rolePreview';
import { roleName } from '../lib/roles';
import { Icon } from './Icon';

// Shown above every page, on the desktop and the phone, while a manager
// previews a role.
export function RolePreviewBanner() {
  const { user } = useAuth();
  const { t } = useT();
  if (!user?.preview) return null;
  return (
    <div className="role-preview-banner">
      <Icon name="eye" size={13} />
      <span>
        {t('previewingAsRole', { role: roleName(t, user.preview) })}
        <span className="role-preview-more"> {t('previewingMore')}</span>
      </span>
      <LeavePreview />
    </div>
  );
}

// Says itself when it fails: it also stands where no shell shows dialogs.
export function LeavePreview() {
  const { t } = useT();
  const switchTo = useSwitchPreview();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const leave = () => {
    setBusy(true);
    setFailed(false);
    switchTo(null).catch(() => setFailed(true)).finally(() => setBusy(false));
  };
  return (
    <span className="role-preview-leave">
      {failed && <span role="alert">{t('previewLeaveFailed')}</span>}
      <button type="button" className="btn sm" onClick={leave} disabled={busy}>{t('previewLeave')}</button>
    </span>
  );
}
