import { ACCESSES, GRANTABLE_ACCESS, withoutOrphans, type AccessKey } from '@recycle-erp/shared';
import { DESKTOP_NAV } from '../../../lib/desktopNav';
import { useT } from '../../../lib/i18n';
import { Toggle } from './_shared';

// View-only tabs whose figures include what things cost and sold for: a role
// given one sees them, so the screen says so before it is given.
const MONEY = new Set<AccessKey>([
  'sellorders.view', 'inventory_costs.view', 'inventory_data.view',
  'payments.view', 'rmb.view', 'activity.view', 'aftersales.view',
]);

export type AccessRow = {
  key: AccessKey;
  labelKey: string;
  /** The sidebar entry it sits under, as "Accounting" for Payments. */
  parentKey: string | null;
  /** The tab it is a part of: drawn under that one, and off while that is off. */
  needs: AccessKey | null;
  noteKey: string | null;
  gives: 'work' | 'view';
  money: boolean;
};

const GRANTABLE = new Set(GRANTABLE_ACCESS);
const DEF = new Map(ACCESSES.map(a => [a.key, a]));

// In the sidebar's groups and order, so a role reads as the menu its members
// will see. Submit and Purchase orders share one access, named as the list.
export const ACCESS_GROUPS: readonly { tKey: string; rows: readonly AccessRow[] }[] = (() => {
  const seen = new Set<AccessKey>();
  return DESKTOP_NAV.map(group => {
    const rows: AccessRow[] = [];
    const add = (key: AccessKey | null, parentKey: string | null) => {
      if (!key || !GRANTABLE.has(key) || seen.has(key)) return;
      seen.add(key);
      const def = DEF.get(key)!;
      rows.push({
        key, labelKey: def.labelKey, parentKey, needs: def.needs ?? null, noteKey: def.noteKey ?? null,
        gives: def.gives, money: def.gives === 'view' && MONEY.has(key),
      });
      for (const part of ACCESSES) if (part.needs === key) add(part.key, parentKey);
    };
    for (const item of group.items) {
      if ('children' in item) for (const leaf of item.children) add(leaf.access, item.tKey);
      else add(item.access, null);
    }
    return { tKey: group.tKey, rows };
  }).filter(g => g.rows.length > 0);
})();

const ROW = new Map(ACCESS_GROUPS.flatMap(g => g.rows.map(r => [r.key, r] as const)));

type T = (key: string, vars?: Record<string, string | number>) => string;

/** The tab an access opens, as the member sees it in the sidebar. */
export function accessLabel(t: T, key: AccessKey): string {
  const row = ROW.get(key);
  if (!row) return t(DEF.get(key)?.labelKey ?? key);
  const tab = row.needs && ROW.get(row.needs);
  return [row.parentKey, tab && tab.labelKey, row.labelKey].filter(k => !!k).map(k => t(k!)).join(' › ');
}

/**
 * `held` after the switch for `key` is moved. One that comes from the role
 * stays, and a tab turned off takes its parts with it.
 */
export function nextHeld(held: readonly AccessKey[], fixed: readonly AccessKey[], key: AccessKey, on: boolean): AccessKey[] {
  if (fixed.includes(key)) return [...held];
  const next = new Set(held);
  if (on) next.add(key); else next.delete(key);
  const kept = withoutOrphans([...fixed, ...next]);
  return GRANTABLE_ACCESS.filter(k => next.has(k) && kept.includes(k));
}

export function AccessGrid({ held, fixed = [], onChange, readOnly = false, editable, worksAll = false }: {
  held: readonly AccessKey[];
  /** On and locked: what the member's role gives. */
  fixed?: readonly AccessKey[];
  onChange?: (next: AccessKey[]) => void;
  readOnly?: boolean;
  /** Which of the rest may be moved now; all of them when left out. */
  editable?: (key: AccessKey) => boolean;
  /** The Manager role: it works on every tab, so no tab reads as view only,
   *  and the cost warning, which is about granting a tab, says nothing. */
  worksAll?: boolean;
}) {
  const { t } = useT();
  return (
    <div className="access-grid">
      {ACCESS_GROUPS.map(group => (
        <div key={group.tKey} className="access-group">
          <div className="access-group-title">{t(group.tKey)}</div>
          {group.rows.map(row => {
            const isFixed = fixed.includes(row.key);
            const label = accessLabel(t, row.key);
            const tabOff = row.needs !== null && !held.includes(row.needs) && !fixed.includes(row.needs);
            const locked = readOnly || isFixed || tabOff || !onChange || (editable !== undefined && !editable(row.key));
            return (
              <div key={row.key} className={'access-row' + (row.needs ? ' is-part' : '')}>
                <div className="access-row-main">
                  <span className="access-row-label">{row.needs ? t(row.labelKey) : label}</span>
                  <span className="access-row-tags">
                    <span className={'chip ' + (worksAll || row.gives === 'work' ? 'info' : 'muted')}>
                      {t(worksAll || row.gives === 'work' ? 'accessCanWork' : 'accessViewOnly')}
                    </span>
                    {row.money && !worksAll && <span className="chip warn">{t('accessShowsCosts')}</span>}
                    {isFixed && <span className="chip">{t('accessFromRole')}</span>}
                  </span>
                  {row.noteKey && <span className="access-row-note">{t(row.noteKey)}</span>}
                </div>
                <Toggle
                  checked={!tabOff && (isFixed || held.includes(row.key))}
                  disabled={locked}
                  ariaLabel={label}
                  onChange={on => onChange?.(nextHeld(held, fixed, row.key, on))}
                />
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
