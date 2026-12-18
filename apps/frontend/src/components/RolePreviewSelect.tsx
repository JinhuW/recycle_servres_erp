import { useState } from 'react';
import { handleFetchError } from '../lib/errorToast';
import { useT } from '../lib/i18n';
import { usePreviewChoices, useSwitchPreview } from '../lib/rolePreview';
import { roleName } from '../lib/roles';
import { useAuth } from '../lib/auth';

// Which role a manager sees the app as: on the desktop's Tweaks panel and the
// phone's Profile.
export function RolePreviewSelect({ style }: { style?: React.CSSProperties }) {
  const { t } = useT();
  const { user } = useAuth();
  const choices = usePreviewChoices();
  const switchTo = useSwitchPreview();
  const [busy, setBusy] = useState(false);
  const select = (
    <select
      className="select"
      aria-label={t('roleViewLabel')}
      value={user?.preview?.id ?? ''}
      disabled={busy}
      onChange={e => {
        setBusy(true);
        switchTo(e.target.value || null).catch(handleFetchError).finally(() => setBusy(false));
      }}
      style={style}
    >
      <option value="">{t('managerFullAccess')}</option>
      {choices.map(r => <option key={r.id} value={r.id}>{roleName(t, r)}</option>)}
    </select>
  );
  if (!user?.preview) return select;
  // The server refuses the list of roles inside a preview.
  return (
    <div className="role-preview-select" style={{ maxWidth: style?.maxWidth }}>
      {select}
      <span>{t('rolePickerMore')}</span>
    </div>
  );
}
