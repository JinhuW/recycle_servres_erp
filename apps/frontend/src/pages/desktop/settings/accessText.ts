// What Settings ▸ Roles and a member's Access tab say about a change: before
// it (the confirm), after it (the history) and when the API refuses it.

import { parseAccess, type AccessEvent, type AccessKey } from '@recycle-erp/shared';
import { ApiError } from '../../../lib/api';
import { handleFetchError } from '../../../lib/errorToast';
import { roleName, storedRoleName } from '../../../lib/roles';
import { accessLabel } from './AccessGrid';

type T = (key: string, vars?: Record<string, string | number>) => string;

export function joinList(locale: string, items: readonly string[]): string {
  return new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(items);
}

const labels = (t: T, locale: string, keys: readonly string[]) =>
  joinList(locale, parseAccess(keys).map(k => accessLabel(t, k)));

const minus = (a: readonly string[], b: readonly string[]) => a.filter(k => !b.includes(k));

/** The confirm's lines for saving a role: who holds it, and what they gain and lose. */
export function roleSaveLines(t: T, locale: string, c: {
  members: readonly string[];
  before: readonly AccessKey[];
  after: readonly AccessKey[];
  nameBefore: string;
  nameAfter: string;
}): string[] {
  const lines: string[] = [];
  if (c.nameBefore !== c.nameAfter) lines.unshift(t('rolesSaveRenamed', { from: c.nameBefore, to: c.nameAfter }));
  const gained = minus(c.after, c.before);
  const lost = minus(c.before, c.after);
  if (c.members.length === 0) {
    lines.unshift(t('rolesSaveNobody'));
  } else {
    lines.unshift(t('rolesSaveWho', { n: c.members.length, names: joinList(locale, c.members) }));
    if (gained.length === 0 && lost.length === 0) lines.push(t('rolesSaveNoChange'));
  }
  // With nobody holding it, the change is to the role alone.
  const nobody = c.members.length === 0;
  if (gained.length > 0) lines.push(t(nobody ? 'rolesSaveGives' : 'rolesSaveGain', { list: labels(t, locale, gained) }));
  if (lost.length > 0) lines.push(t(nobody ? 'rolesSaveStops' : 'rolesSaveLose', { list: labels(t, locale, lost) }));
  // Holders' extras aren't listed here, so a gain is one only for those without it.
  if (gained.length > 0 && !nobody) lines.push(t('rolesSaveGainNote'));
  if (lost.length > 0 && !nobody) lines.push(t('rolesSaveLoseNote'));
  return lines;
}

/**
 * The name box holds the stored name, so leaving it alone, or typing and
 * deleting, is no change. The confirm speaks of an unrenamed built-in role in
 * the reader's language.
 */
export function roleNameCopy(t: T, role: { id: string; name: string }, draftName: string): {
  dirty: boolean; title: string; nameBefore: string; nameAfter: string;
} {
  const nameBefore = roleName(t, role);
  const next = draftName.trim();
  const dirty = next !== role.name;
  const nameAfter = dirty ? next : nameBefore;
  return { dirty, title: t('rolesSaveTitle', { role: nameAfter }), nameBefore, nameAfter };
}

const LAST_MANAGER = "Can't remove the last active manager";

/** A refused access write in a sentence; the API's codes never reach the screen. */
export function refusalText(t: T, err: unknown, ctx: { roleName?: string } = {}): string {
  if (!(err instanceof ApiError)) return err instanceof Error ? err.message : String(err);
  const code = (err.body as { code?: unknown } | null | undefined)?.code;
  if (err.status === 403) return t('accessErrForbidden');
  if (code === 'gate_not_enforced') return t('accessErrNotEnforced');
  if (code === 'custom_access_in_use') return t('accessErrCustomInUse');
  if (code === 'role_in_use') return t('accessErrRoleInUse', { role: ctx.roleName ?? '' });
  if (err.status === 400 && err.message === LAST_MANAGER) return t('accessErrLastManager');
  // The only other conflict a role write answers.
  if (err.status === 409 && code === undefined && /^There is already a role called /.test(err.message)) {
    return t('accessErrNameTaken');
  }
  return err.message;
}

/**
 * A member's save is the profile and role first, then the extras. When the
 * second call is refused the first has landed, and the sentence says so, as
 * when a second manager took the saver's access meanwhile.
 */
export function memberSaveRefusal(t: T, err: unknown, landed: 'nothing' | 'role' | 'details'): string {
  if (landed === 'nothing') return refusalText(t, err);
  const why = err instanceof ApiError && err.status === 403 ? t('memExtrasForbidden') : refusalText(t, err);
  return t(landed === 'role' ? 'memSavedRoleButExtras' : 'memSavedDetailsButExtras', { why });
}

export function signOutText(t: T, name: string, self: boolean): string {
  return self ? t('memSignOutBodySelf') : t('memSignOutBody', { name });
}

/** One change, in words. `before`/`after` are a role's set or a member's extras. */
export function historyLine(t: T, locale: string, e: AccessEvent): string {
  const before = e.before ?? [];
  const after = e.after ?? [];
  const added = parseAccess(minus(after, before));
  const removed = parseAccess(minus(before, after));
  const parts: string[] = [];
  switch (e.kind) {
    case 'role_created':
      parts.push(added.length > 0 ? t('accHistCreated', { list: labels(t, locale, added) }) : t('accHistCreatedEmpty'));
      break;
    case 'role_edited':
      if (e.roleNameBefore) parts.push(t('accHistRenamed', { from: e.roleNameBefore, to: e.roleName ?? '' }));
      if (added.length > 0) parts.push(t('accHistGave', { list: labels(t, locale, added) }));
      if (removed.length > 0) parts.push(t('accHistTook', { list: labels(t, locale, removed) }));
      break;
    case 'role_deleted':
      parts.push(t('accHistDeleted'));
      break;
    case 'member_role': {
      parts.push(t('accHistMoved', {
        from: storedRoleName(t, e.roleNameBefore ?? ''), to: storedRoleName(t, e.roleName ?? ''),
      }));
      // The move clears the extras; any given back with it are the `after`.
      if (removed.length > 0) parts.push(t('accHistExtrasCleared', { list: labels(t, locale, removed) }));
      if (added.length > 0) parts.push(t('accHistExtrasAdded', { list: labels(t, locale, added) }));
      break;
    }
    case 'member_extras':
      if (added.length > 0) parts.push(t('accHistExtrasAdded', { list: labels(t, locale, added) }));
      if (removed.length > 0) parts.push(t('accHistExtrasRemoved', { list: labels(t, locale, removed) }));
      break;
    case 'signed_out':
      parts.push(t('accHistSignedOut'));
      break;
    case 'mode':
      parts.push(t(after[0] === 'enforce' ? 'accHistModeOn' : 'accHistModeOff'));
      break;
  }
  return parts.join(' ');
}

/**
 * For the reads after an access write. Refused means this manager lost the
 * right to manage access meanwhile: the app re-reads what they hold and takes
 * the section away, and the write's own dialog has said why.
 */
export function readFailed(err: unknown): void {
  if (err instanceof ApiError && err.status === 403) return;
  handleFetchError(err);
}
