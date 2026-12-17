import type { AccessKey } from '@recycle-erp/shared';
import { Icon } from './Icon';
import { useMayWork } from '../lib/access';
import { useT } from '../lib/i18n';

/** Why a page has no buttons, under its title; nothing for whoever may work there. */
export function ViewOnlyNote({ access, phone = false }: { access: AccessKey; phone?: boolean }) {
  const { t } = useT();
  if (useMayWork(access)) return null;
  return phone ? (
    <div className="ph-info-banner view-only-note"><Icon name="lock" size={14} /><span>{t('viewOnlyNote')}</span></div>
  ) : (
    <div className="page-sub view-only-note"><Icon name="lock" size={12} /> {t('viewOnlyNote')}</div>
  );
}
