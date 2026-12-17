import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { heldAccess } from './access';
import { api, ApiError, checkAccess, onAccessCheck, type AccessAnswer } from './api';
import { takeBoot } from './boot';
import { splitHash } from './route';
import { leavesPage } from './shownRoute';
import { loadLookups, resetLookups } from './lookups';
import { loadWorkspaceSettings, resetWorkspaceSettings } from './workspace';
import { resetWarehouses } from './warehouses';
import { resetAiModels } from './aiModels';
import type { User, Lang } from './types';

// Drop all client-side auth state. Shared by the user-initiated logout() and
// the no-session `auth:unauthorized` path so both clear identically.
function clearLocalAuthState(setUser: (u: User | null) => void) {
  setUser(null);
  resetLookups();
  resetWorkspaceSettings();
  resetWarehouses();
  resetAiModels();
}

// The counterpart of `auth:unauthorized`: a session now exists. lib/beacon.ts
// listens, to release telemetry that 401ed before the user was logged in. An
// event rather than a direct call because api.ts announces the same thing on a
// silent refresh, and it cannot import beacon.ts — beacon.ts imports rawFetch
// from it.
function signalSessionEstablished(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('auth:established'));
}

// Decide what `auth:unauthorized` should do. With a live user we run the full
// logout (server revoke + local reset). With no user — e.g. the bootstrap
// /api/me 401 on a logged-out cold load — there is no session to revoke, so we
// skip the pointless POST /api/auth/logout and just ensure local state is
// clear. Exported for unit testing without a React renderer.
export function handleUnauthorized(
  currentUser: User | null,
  logout: () => Promise<void> | void,
  setUser: (u: User | null) => void,
): void {
  if (currentUser) {
    void logout();
  } else {
    clearLocalAuthState(setUser);
  }
}

// Lookups and workspace settings are best-effort: a transient failure must not
// look like an auth failure, abort an otherwise-successful login, or strand a
// valid user on the login screen. Both loaders reset themselves on failure, so
// they stay retry-able. The cold-load bootstrap runs them in parallel with
// /api/me; login runs them one after the other before setting the user.
async function loadSessionCaches(ctx: 'bootstrap' | 'login'): Promise<void> {
  const when = ctx === 'login' ? ' after login' : '';
  const load = async (fn: () => Promise<void>, what: string) => {
    try { await fn(); }
    catch (e) {
      // eslint-disable-next-line no-console
      console.warn(`${what} failed to load${when}; continuing.`, e);
    }
  };
  if (ctx === 'login') {
    await load(loadLookups, 'Lookups');
    await load(loadWorkspaceSettings, 'Workspace settings');
    return;
  }
  await Promise.all([load(loadLookups, 'Lookups'), load(loadWorkspaceSettings, 'Workspace settings')]);
}

const ACCESS_FIELDS = ['role', 'ebayAccess', 'access', 'viewAccess', 'preview', 'roleId', 'roleName'] as const;
const accessOf = (u: User): Partial<User> => Object.fromEntries(ACCESS_FIELDS.map(k => [k, u[k] ?? undefined]));

/**
 * Re-reads what the member may do. Only that is taken from the answer: the
 * language, the warehouse and the preferences here may be newer than the
 * server's. An unchanged answer sets nothing, so the page they are on isn't
 * redrawn. `leavesPage` says whether someone is moved off the page shown.
 */
export async function rereadAccess(
  currentUser: () => User | null,
  setUser: (u: User) => void,
  leavesPage: (u: User) => boolean,
): Promise<AccessAnswer> {
  const { user: fresh } = await api.getQuiet<{ user: User }>('/api/me');
  const was = currentUser();
  const now = heldAccess(fresh);
  return {
    takesAway: heldAccess(was).some(k => !now.includes(k)),
    apply: () => {
      const user = currentUser();
      if (!user || user.id !== fresh.id) return false;
      const next = { ...user, ...accessOf(fresh) };
      if (JSON.stringify(accessOf(user)) === JSON.stringify(accessOf(next))) return false;
      const lost = leavesPage(next);
      setUser(next);
      return lost;
    },
  };
}

/** Runs `run` each time the window is looked at again. */
export function onReturn(run: () => void, win: Window = window, doc: Document = document): () => void {
  const onVisible = () => { if (doc.visibilityState === 'visible') run(); };
  doc.addEventListener('visibilitychange', onVisible);
  win.addEventListener('focus', run);
  return () => {
    doc.removeEventListener('visibilitychange', onVisible);
    win.removeEventListener('focus', run);
  };
}

// The shells mark the body with which of them is up.
const leavesShownPage = (u: User) => leavesPage(
  document.body.classList.contains('phone-mode') ? 'phone' : 'desktop', u, splitHash(window.location.hash).path || '/');

type AuthState = {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  setLanguage: (lang: Lang) => Promise<void>;
  setDefaultWarehouse: (warehouseId: string | null) => Promise<void>;
  // Set to true after a successful login() when the freshly-authenticated user
  // is a manager — the app shell renders the RolePicker gate so they can pick
  // whether to enter as Manager or as another role. NOT set when the session is
  // restored from /api/me on cold-load: a page reload should respect the
  // already-chosen preview without re-asking.
  pendingRoleChoice: boolean;
  confirmRoleChoice: () => void;
};

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingRoleChoice, setPendingRoleChoice] = useState(false);
  // Mirror `user` so the once-bound auth:unauthorized listener can read the
  // live value without re-subscribing on every user change.
  const userRef = useRef<User | null>(user);
  userRef.current = user;

  // On mount: bootstrap the session from the auth cookie via /api/me and load
  // DB-backed lookup data (catalog dropdowns, statuses, payment terms, price
  // sources) in parallel. Lookups are fetched here so every authenticated page
  // can read them synchronously from lib/lookups.ts module state. The api
  // client already attempts a silent refresh before surfacing a 401, so a 401
  // here just means "no valid session" — treat it as logged-out, quietly.
  useEffect(() => {
    Promise.all([
      // takeBoot picks up the fetch the boot script started before the entry
      // bundle parsed. Null means there wasn't a usable one — no boot script in
      // dev, or a 401 — and the api.get path then refreshes and retries, which
      // the raw boot fetch deliberately does not.
      (async () => {
        const pre = await takeBoot<{ user: User }>('/api/me');
        const r = pre ?? await api.get<{ user: User }>('/api/me');
        setUser(r.user);
        signalSessionEstablished();
      })(),
      loadSessionCaches('bootstrap'),
    ])
      .catch((e) => {
        // Not logged in: quietly stay on the login screen, no console error,
        // no bounce. Re-surface anything that isn't an auth failure.
        if (e instanceof ApiError && e.status === 401) {
          setUser(null);
          return;
        }
        // eslint-disable-next-line no-console
        console.warn('Session bootstrap failed; continuing as logged-out.', e);
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const login = async (email: string, password: string) => {
    const r = await api.post<{ user: User }>('/api/auth/login', { email, password });
    await loadSessionCaches('login');
    setUser(r.user);
    // Before the role picker, deliberately: the session is real whichever role
    // a manager then picks, and anything held for one has waited long enough.
    signalSessionEstablished();
    // Only managers see the picker — for purchasers there's only one path in.
    if (r.user.role === 'manager') setPendingRoleChoice(true);
  };

  const confirmRoleChoice = () => setPendingRoleChoice(false);

  const logout = async () => {
    // Best-effort: server revokes the refresh token and clears the auth
    // cookies. Even if it fails (offline/expired) we still drop local state.
    await api.post('/api/auth/logout', {}).catch(() => {});
    clearLocalAuthState(setUser);
    setPendingRoleChoice(false);
  };

  // api.ts fires `auth:unauthorized` when any call gets a 401 mid-session
  // (expired/revoked token). Drop to the login screen instead of leaving the
  // user staring at stale data while every request silently fails. But on a
  // logged-out cold load the bootstrap's own /api/me 401 also fires this — and
  // hitting POST /api/auth/logout when there was never a session is pointless
  // (and noisy). So only do the server logout when a user is actually set;
  // otherwise just ensure local state is clear. A user-initiated logout()
  // from the UI is unaffected and always hits the server.
  useEffect(() => {
    // Read the current user lazily via a ref so the once-bound listener still
    // sees the live value without re-subscribing on every user change.
    const onUnauthorized = () => handleUnauthorized(userRef.current, logout, setUser);
    window.addEventListener('auth:unauthorized', onUnauthorized);
    return () => window.removeEventListener('auth:unauthorized', onUnauthorized);
    // logout only touches stable setters/module resets; safe to bind once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const stop = onAccessCheck(() => rereadAccess(() => userRef.current, setUser, leavesShownPage));
    const off = onReturn(() => { if (userRef.current) void checkAccess(); });
    return () => { stop(); off(); };
  }, []);

  const setLanguage = async (lang: Lang) => {
    if (!user) return;
    setUser({ ...user, language: lang });
    try { await api.patch('/api/me', { language: lang }); }
    catch { /* keep optimistic update; revisit if it gets noisy */ }
  };

  // Not optimistic like setLanguage: an unknown warehouse is a 400 the caller
  // must surface, so the local user only updates once the server accepts it.
  const setDefaultWarehouse = async (warehouseId: string | null) => {
    if (!user) return;
    await api.patch('/api/me', { defaultWarehouseId: warehouseId });
    setUser({ ...user, defaultWarehouseId: warehouseId });
  };

  return (
    <Ctx.Provider value={{ user, loading, login, logout, setLanguage, setDefaultWarehouse, pendingRoleChoice, confirmRoleChoice }}>
      {children}
    </Ctx.Provider>
  );
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth must be inside AuthProvider');
  return v;
}
