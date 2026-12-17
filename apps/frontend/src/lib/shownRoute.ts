// Which page an address shows, and where the address should be instead: one
// decision for both shells, made before anything mounts or fetches.

import { heldAccess } from './access';
import { desktopViewFor } from './desktopNav';
import { phoneMayOpen } from './phoneNav';
import { effectiveUser, type EffectiveUser } from './rolePreview';
import {
  DESKTOP_VIEW_TO_PATH, isAuthorizePath, matchPoCheck, pathToDesktopView, pathToMobileView,
  type DesktopViewId, type MobileViewId,
} from './route';
import type { User } from './types';

export type RouteInput = {
  user: EffectiveUser;
  /** A manager has signed in and not yet said which role to enter as. */
  pendingRoleChoice: boolean;
  path: string;
};

export type ShownRoute<View> = {
  view: View;
  /** Whether an order the address names may be fetched. */
  ordersOpen: boolean;
  /** The address to put in place of this one, or null to leave it. */
  landing: string | null;
};

// Until the user is known and has chosen a role, what they may open isn't
// settled, and the address they came for must outlast the wait.
const settled = ({ user, pendingRoleChoice }: RouteInput) => !!user && !pendingRoleChoice;

export function desktopRoute(input: RouteInput): ShownRoute<DesktopViewId> {
  const { user, path } = input;
  const held = heldAccess(user);
  const asked = pathToDesktopView(path);
  const view = desktopViewFor(held, asked);
  if (!user || !settled(input)) return { view, ordersOpen: false, landing: null };
  const ordersOpen = held.includes('orders.view');
  // What a manager's connector consent grants is their own, whatever they preview.
  if (user.previewing && isAuthorizePath(path)) return { view, ordersOpen, landing: null };
  if (view !== asked) return { view, ordersOpen, landing: DESKTOP_VIEW_TO_PATH[view] };
  // Box check is a manager's page; anyone else lands on the PO itself.
  const check = matchPoCheck(path);
  return { view, ordersOpen, landing: check && user.role !== 'manager' ? '/purchase-orders/' + check.id : null };
}

export const isSharePath = (path: string) => path === '/share-target' || path.startsWith('/share-target?');

export function phoneRoute(input: RouteInput): ShownRoute<MobileViewId> {
  const { user, path } = input;
  const held = heldAccess(user);
  const asked = pathToMobileView(path);
  const view = phoneMayOpen(held, asked) ? asked : 'home';
  if (!user || !settled(input)) return { view, ordersOpen: false, landing: null };
  const ordersOpen = held.includes('orders.view');
  return { view, ordersOpen, landing: view !== asked || (isSharePath(path) && !ordersOpen) ? '/' : null };
}

/** Whether `user`, as they stand now, is moved off the page at `path`. */
export function leavesPage(shell: 'desktop' | 'phone', user: User, path: string): boolean {
  const input = { user: effectiveUser(user), pendingRoleChoice: false, path };
  return (shell === 'phone' ? phoneRoute(input) : desktopRoute(input)).landing !== null;
}
