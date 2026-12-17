// Lets an MCP tool read through the same GET handler the SPA calls, as the
// connector's user, so an agent's numbers are the UI's numbers. Profit, cost
// and commission live in route SQL; a tool with its own query would drift.
//
// Identity rides a WeakMap keyed on the Request object, which authMiddleware
// checks before the cookie. Only this module creates those Requests, so a
// network request can never be a key: there is no header to forge.

import type { Sql } from 'postgres';
import { accessCols, withAccess, type RawUser } from '../lib/access';
import type { Env, OAuthCtx, User } from '../types';

type FetchApp = { fetch: (req: Request, env: Env) => Response | Promise<Response> };

const bridgeUsers = new WeakMap<Request, User>();
let bridgeApp: FetchApp | null = null;

export function setBridgeApp(app: FetchApp): void {
  bridgeApp = app;
}

export function bridgedUser(req: Request): User | undefined {
  return bridgeUsers.get(req);
}

// Past this the result stops growing and says where to resume: enough for
// thousands of rows, short of what a chat model can hold in context.
export const MAX_RESULT_CHARS = 300_000;
// Most list routes clamp `limit` to 200; ask for the most they allow.
const PAGE_LIMIT = '200';

const SEGMENT_RE = /^[A-Za-z0-9_.-]{1,100}$/;

/** A path segment from a tool argument, or a thrown message the model can act on. */
export function segment(value: unknown, name: string): string {
  // '.' and '..' pass the pattern but are dot segments: the URL parser would
  // resolve them and send the read to a path no registry entry names.
  if (typeof value !== 'string' || !SEGMENT_RE.test(value) || value === '.' || value === '..') {
    throw new Error(`${name} must be an id made of letters, digits, '-', '_' or '.'`);
  }
  return encodeURIComponent(value);
}

export async function loadBridgeUser(sql: Sql, ctx: OAuthCtx): Promise<User> {
  if (!ctx.userId) {
    throw new Error('this tool reads as a signed-in user; a service-client token has none');
  }
  const rows = await sql<RawUser[]>`
    SELECT id, email, name, initials, role, team, language,
           default_warehouse_id AS "defaultWarehouseId",
           COALESCE(preferences, '{}'::jsonb) AS preferences,
           ${accessCols(sql)}
    FROM users WHERE id = ${ctx.userId} AND active = TRUE LIMIT 1
  `;
  if (rows.length === 0) throw new Error('the connector\'s user is no longer active');
  // "Preview as purchaser" is a lens on the manager's screen. An agent asked
  // for the business's numbers must not inherit it silently.
  const { ['tweaks.rolePreview']: _preview, ...preferences } = rows[0].preferences ?? {};
  return withAccess({ ...rows[0], preferences });
}

type Query = Record<string, string | undefined>;

/** One GET through the app as `user`. Non-2xx becomes a thrown Error. */
export async function bridgeGet(env: Env, user: User, path: string, query: Query = {}): Promise<any> {
  if (!bridgeApp) throw new Error('bridge not initialised');
  const url = new URL(`http://bridge.internal${path}`);
  // The parser normalises the path; if that changed it, the read would land
  // somewhere other than the route the tool names.
  if (url.pathname !== path) throw new Error(`bridge refused a path it would rewrite: ${path}`);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') url.searchParams.set(k, v);
  const headers: Record<string, string> = {};
  if (env.PROXY_SECRET) headers['X-Proxy-Secret'] = env.PROXY_SECRET;
  const req = new Request(url, { method: 'GET', headers });
  bridgeUsers.set(req, user);
  const res = await bridgeApp.fetch(req, env);
  const body = await res.json().catch(() => null) as any;
  if (!res.ok) {
    // Some routes (fleet) put the reason in `detail` beside a bare error code;
    // the model needs the reason to fix its call.
    const parts = [body?.error, body?.detail].filter((s): s is string => typeof s === 'string' && s !== '');
    const msg = parts.length ? parts.join(': ') : `request failed (${res.status})`;
    throw new Error(`${msg} (HTTP ${res.status})`);
  }
  return body;
}

/**
 * Every page of a cursor-paged list, merged under `listKey`. Stops at the
 * route's last page or at MAX_RESULT_CHARS; the result says which, so the
 * model never mistakes a slice for the whole list.
 */
export async function bridgeList(
  env: Env, user: User, path: string, listKey: string, query: Query = {},
): Promise<Record<string, unknown>> {
  const rows: unknown[] = [];
  let size = 0;
  let cursor = query.cursor;
  let last: Record<string, unknown> = {};
  for (;;) {
    const page = await bridgeGet(env, user, path, { ...query, limit: query.limit ?? PAGE_LIMIT, cursor });
    const pageRows = Array.isArray(page?.[listKey]) ? page[listKey] as unknown[] : [];
    rows.push(...pageRows);
    size += JSON.stringify(pageRows).length;
    last = page;
    cursor = typeof page?.nextCursor === 'string' ? page.nextCursor : undefined;
    if (!cursor || pageRows.length === 0 || size >= MAX_RESULT_CHARS || query.limit !== undefined) break;
  }
  const { nextCursor: _n, [listKey]: _rows, ...rest } = last;
  const complete = !cursor;
  return {
    ...rest,
    count: rows.length,
    complete,
    ...(complete ? {} : {
      nextCursor: cursor,
      note: 'Partial: the result hit its size cap. Call again with this cursor for the rest.',
    }),
    [listKey]: rows,
  };
}
