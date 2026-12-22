import { ramShortCode, type RamShortCodeInput } from '@recycle-erp/shared';
import { useT } from '../lib/i18n';

/** `quiet` leaves out a short code that can't be worked out: on a saved lot
 *  "Not recorded" is noise; on a form it says the next field will fill it. */
export function RamShortCode({ line, quiet }: { line: RamShortCodeInput; quiet?: boolean }) {
  const { t } = useT();
  const code = ramShortCode(line);
  const micron = String(line.brand ?? '').trim().toLowerCase() === 'micron';
  if (!code && quiet && !micron) return null;
  return (
    <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 6 }}>
      {(code || !quiet) && <>{t('ramShortCode')}: <output className="mono" aria-label={t('ramShortCode')}>{code ?? t('ramShortCodeUnknown')}</output></>}
      {micron && !code && <div style={{ marginTop: quiet ? 0 : 4 }}>{t('ramShortCodeMicronHint')}</div>}
    </div>
  );
}
