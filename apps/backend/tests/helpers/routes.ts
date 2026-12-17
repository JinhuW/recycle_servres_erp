import app from '../../src/index';

export const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

// Paths whose callers are not a browser session: public pages, connectors,
// login, machine pushes, worker and host-agent bearers, the browser landing
// back from eBay's consent page. A session role means nothing on them.
const SKIPPED_PREFIXES = ['/api/public', '/api/mcp', '/api/auth', '/api/fleet/worker', '/api/ebay/oauth/callback'];
// The fleet host agent's four calls, each under hostAuth (a host token).
const HOST_AGENT = /^\/api\/fleet\/hosts\/:[^/]+\/(desired|stopped|tickets|report)$/;

export function isSessionRoute(path: string): boolean {
  if (path.includes('/push/')) return false;
  if (HOST_AGENT.test(path)) return false;
  return !SKIPPED_PREFIXES.some((p) => path === p || path.startsWith(p + '/'));
}

/** Every registered GET under /api that a signed-in member's session can call, as written (`:id` kept). */
export function sessionGetPaths(): string[] {
  const out = new Set<string>();
  for (const r of app.routes) {
    // Wildcard middleware shows up as ALL (and as `/*` paths); neither is a route.
    if (r.method !== 'GET') continue;
    if (!r.path.startsWith('/api') || r.path.includes('*')) continue;
    if (isSessionRoute(r.path)) out.add(r.path);
  }
  return [...out].sort();
}

/** `:id`, `:id{[0-9]+}` and the like become a uuid that matches nothing. */
export function fillParams(path: string): string {
  return path.replace(/:[A-Za-z_][A-Za-z0-9_]*(\{[^}]*\})?\??/g, ZERO_UUID);
}
