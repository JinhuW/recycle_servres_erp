import { useState } from 'react';
import { Modal } from '../../../components/Modal';
import { handleFetchError, showSuccessToast } from '../../../lib/errorToast';
import { fleetApi, type FleetIpUsage } from '../../../lib/fleet';
import { useT } from '../../../lib/i18n';
import { Clock, ConfirmDialogBody } from './shared';

// ─── The accounts behind a proxy's exit IP ────────────────────────────────────
// A proxy row on the Proxies tab unfolds into these: every account its IP has
// carried (fleet/ipUsage.ts counts them against max_accounts_per_ip), and the
// manager's Mark reusable, which restarts that count. The count is the IP's, so
// two ports on one IP show the same accounts.

/** `host:port` of a `scheme://host:port` exit. */
const portName = (exit: string): string => exit.replace(/^[a-z0-9]+:\/\//i, '');

/** Every account the IP has carried, newest first, and the slots still to sign in there. */
export function IpAccounts({ usage, now }: { usage: FleetIpUsage; now: number }) {
  const { t } = useT();
  return (
    <table className="fp-table fleet-table fleet-ip-accounts">
      <thead>
        <tr>
          <th>{t('fleetColAccount')}</th>
          <th>{t('fleetColFirstSeen')}</th>
          <th>{t('fleetColLastSeen')}</th>
          <th>{t('fleetColVia')}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {usage.reserved.map(no => (
          <tr key={`r${no}`}>
            <td>{t('fleetAccountN', { no })}</td>
            <td colSpan={3} className="fp-muted">{t('fleetIpNotSignedIn')}</td>
            <td><span className="chip muted" title={t('fleetIpReservedHint')}>{t('fleetIpWaiting')}</span></td>
          </tr>
        ))}
        {usage.accounts.map(a => (
          <tr key={a.account_no} className={a.before_reset ? 'fp-muted' : undefined}>
            <td>
              <span className="fp-holder">
                <span>{t('fleetAccountN', { no: a.account_no })}</span>
                <small className="mono">{a.uid}</small>
              </span>
            </td>
            <td><Clock at={a.first_seen_at} now={now} /></td>
            <td><Clock at={a.last_seen_at} now={now} /></td>
            <td className="mono">{a.proxy_url ? portName(a.proxy_url) : '—'}</td>
            <td>
              {a.on_now && <span className="chip pos" title={t('fleetIpOnNowHint')}>{t('fleetIpOnNow')}</span>}
              {a.before_reset && <span className="chip muted" title={t('fleetIpBeforeResetHint')}>{t('fleetIpBeforeReset')}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ReusableDialog({ usage, onClose, onDone }: { usage: FleetIpUsage; onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const onNow = usage.accounts.filter(a => a.on_now).length + usage.reserved.length;
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await fleetApi.markIpReusable(usage.ip);
      showSuccessToast(t('fleetIpReusableDone', { ip: usage.ip }));
      onDone();
    } catch (e) {
      handleFetchError(e);
      setBusy(false);
    }
  };
  return (
    <Modal onClose={() => { if (!busy) onClose(); }} shellStyle={{ maxWidth: 480 }}>
      <ConfirmDialogBody title={t('fleetIpReusableTitle', { ip: usage.ip })} confirm={t('fleetIpReusable')} busy={busy}
        onClose={onClose} onConfirm={confirm}
        body={<>
          <p>{t('fleetIpReusableBody', { n: usage.used })}</p>
          {onNow > 0 && <p className="fp-warn">{t('fleetIpReusableStill', { n: onNow })}</p>}
        </>} />
    </Modal>
  );
}
