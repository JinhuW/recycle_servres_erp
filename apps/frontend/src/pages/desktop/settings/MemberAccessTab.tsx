import { GRANTABLE_ACCESS, type AccessEvent, type AccessGateMode, type AccessKey } from '@recycle-erp/shared';
import { Icon } from '../../../components/Icon';
import { TableSkeleton } from '../../../components/Skeleton';
import { fmtDate, relTime } from '../../../lib/format';
import { useT } from '../../../lib/i18n';
import { roleCardDesc, roleName, type RoleSummary } from '../../../lib/roles';
import { AccessGrid, accessLabel } from './AccessGrid';
import { historyLine, joinList } from './accessText';

/** GET /api/members/:id/access */
export type MemberAccessAnswer = {
  roleId: string;
  roleAccess: AccessKey[];
  extras: { access: AccessKey; grantedBy: { id: string; name: string } | null; grantedAt: string }[];
  history: AccessEvent[];
};

export function AccessHistory({ items }: { items: readonly AccessEvent[] }) {
  const { t, locale } = useT();
  if (items.length === 0) return <div className="help">{t('rolesNoHistory')}</div>;
  return (
    <ul className="access-history">
      {items.map(e => (
        <li key={e.id}>
          <span className="access-history-when" title={fmtDate(e.at, locale)}>{relTime(e.at, locale)}</span>
          <span className="access-history-who">{e.actor?.name ?? t('accHistNobody')}</span>
          <span className="access-history-what">{historyLine(t, locale, e)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * A member's role, what it gives, the extras given to them alone, and the
 * history of all three. The modal around it owns the draft and saves it.
 */
export function MemberAccessTab({
  memberName, roles, mode, answer, roleId, onRole, extras, onExtras, self,
}: {
  memberName: string;
  /** The signed-in manager's own record. */
  self: boolean;
  roles: readonly RoleSummary[];
  mode: AccessGateMode;
  answer: MemberAccessAnswer | null;
  roleId: string;
  onRole: (id: string) => void;
  extras: readonly AccessKey[];
  onExtras: (next: AccessKey[]) => void;
}) {
  const { t, locale } = useT();
  const log = mode === 'log';
  const role = roles.find(r => r.id === roleId);
  const saved = answer?.extras.map(e => e.access) ?? [];
  const clearing = answer !== null && roleId !== answer.roleId && saved.length > 0;
  // Off Manager they no longer manage access, so the API would refuse the
  // extras sent after the move.
  const leavingManager = self && answer?.roleId === 'manager' && roleId !== 'manager';

  return (
    <>
      <div className="role-picker">
        {roles.map(r => {
          // Nothing but a built-in role can be given before limits are on.
          const closed = log && !r.builtIn && r.id !== answer?.roleId;
          // A pick made before the saved role is read would be overwritten by it.
          const waiting = answer === null;
          return (
            <label key={r.id} className={'role-card ' + (roleId === r.id ? 'active' : '') + (closed ? ' is-closed' : '')}>
              <input
                type="radio"
                name="role"
                value={r.id}
                checked={roleId === r.id}
                disabled={closed || waiting}
                onChange={() => onRole(r.id)}
              />
              <div className="role-card-body">
                <div className="role-card-title">
                  {roleName(t, r)}
                  {answer?.roleId === r.id && <span className="chip accent">{t('memCurrentRole')}</span>}
                </div>
                <div className="role-card-desc">{closed ? t('memRoleNeedsLimits') : roleCardDesc(t, r)}</div>
              </div>
            </label>
          );
        })}
      </div>

      {clearing && (
        <div className="access-warning" role="status">
          <Icon name="alert" size={14} />
          <span>{t('memAccessClearsExtras', {
            name: memberName, list: joinList(locale, saved.map(k => accessLabel(t, k))),
          })}</span>
        </div>
      )}

      <div className="member-access-head">
        <div className="card-title">{t('memAccessExtras')}</div>
        <div className="card-sub">{t('memAccessExtrasSub')}</div>
      </div>
      {answer === null || !role ? (
        <TableSkeleton rows={6} cols={2} />
      ) : role.locked ? (
        <>
          <div className="help">{t('memAccessManagerAll')}</div>
          <AccessGrid held={GRANTABLE_ACCESS} readOnly worksAll />
        </>
      ) : (
        <>
          {leavingManager
            ? <div className="access-warning" role="status"><Icon name="alert" size={14} /><span>{t('memSelfMoveNoExtras')}</span></div>
            : log && <div className="help">{t('memAccessLogOnlyEbay')}</div>}
          <AccessGrid
            held={extras}
            fixed={role.access}
            readOnly={leavingManager}
            onChange={onExtras}
            editable={log ? k => k === 'ebay.view' || extras.includes(k) : undefined}
          />
        </>
      )}

      <div className="member-access-head">
        <div className="card-title">{t('memAccessHistory')}</div>
      </div>
      {answer === null ? <TableSkeleton rows={3} cols={2} /> : <AccessHistory items={answer.history} />}
    </>
  );
}
