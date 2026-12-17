// A manager looking at the app as another role. The server decides it
// (`User.preview`): what they read is the role's, what they write stays their
// own.

import { useEffect, useState } from 'react';
import { effectiveRole } from '@recycle-erp/shared';
import { api } from './api';
import { useAuth } from './auth';
import { useSavePreference, type SavePreference } from './preferences';
import type { PreviewRole, User } from './types';
import { confirmDiscard, withConfirmedUnload } from './unsavedGuard';

export type EffectiveUser = (User & { previewing?: boolean }) | null;

/** The user the app is drawn for: the previewed role's kind, while there is one. */
export function effectiveUser(user: User | null): EffectiveUser {
  if (!user?.preview) return user;
  const role = effectiveRole(user);
  return {
    ...user, role, previewing: true,
    ebayAccess: role === 'purchaser' && !!user.viewAccess?.includes('ebay.view'),
  };
}

const BUILT_IN: readonly PreviewRole[] = [{ id: 'purchaser', name: 'Purchaser' }, { id: 'ebay', name: 'eBay operator' }];

/**
 * The roles on offer besides Manager. `roles` is null when the list couldn't
 * be read: inside a preview the server refuses it, as it would the role.
 */
export function previewChoices(roles: readonly PreviewRole[] | null, current: PreviewRole | null): PreviewRole[] {
  const known = (roles ?? BUILT_IN).filter(r => r.id !== 'manager');
  if (!current) return known;
  return known.some(r => r.id === current.id)
    ? known.map(r => (r.id === current.id ? current : r))
    : [...known, current];
}

/** previewChoices for the signed-in manager, with the list read where it can be. */
export function usePreviewChoices(): PreviewRole[] {
  const { user } = useAuth();
  const current = user?.preview ?? null;
  const [roles, setRoles] = useState<PreviewRole[] | null>(null);
  const readable = user?.role === 'manager' && !current;
  useEffect(() => {
    if (!readable) return;
    let alive = true;
    api.get<{ roles: PreviewRole[] }>('/api/roles')
      // Not worth a dialog: the built-in roles are still on offer.
      .then(r => { if (alive) setRoles(r.roles); }, () => {});
    return () => { alive = false; };
  }, [readable]);
  return previewChoices(roles, current);
}

/**
 * Starts previewing a role, or with null goes back to the manager's own view.
 * The app is loaded afresh rather than redrawn: pages, badges and lists read
 * under the other view are held in many places, and a reply still under way
 * would land in them after any reset. Rejects, changing nothing, when the save
 * fails.
 */
export async function switchPreview(roleId: string | null, save: SavePreference): Promise<void> {
  if (!(await confirmDiscard())) return;
  await save('tweaks.previewRole', roleId);
  await withConfirmedUnload(() => window.location.reload());
}

export function useSwitchPreview(): (roleId: string | null) => Promise<void> {
  const save = useSavePreference();
  return (roleId) => switchPreview(roleId, save);
}
