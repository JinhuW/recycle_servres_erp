// What every bridged tool file shares: the registry entry's shape, the reader
// a tool reads through, and the schema/argument helpers. Kept apart from the
// registry (bridged.ts) so the per-domain files can import it without a cycle.

import { log } from '../../lib/log';
import type { OAuthScope, User, Env } from '../../types';
import { MAX_RESULT_CHARS, bridgeGet, bridgeList } from '../bridge';

const auditLog = log.child({ module: 'mcp' });

export type Args = Record<string, unknown>;
type Query = Record<string, string | undefined>;
export type Reader = {
  /**
   * One route's answer. Refused past MAX_RESULT_CHARS unless `cap` is false,
   * which a tool may pass only when it trims or filters the answer itself.
   */
  get: (path: string, query?: Query, opts?: { cap?: boolean }) => Promise<any>;
  list: (path: string, listKey: string, query?: Query) => Promise<any>;
};
/** The scopes the calling token holds: a tool leaves out what another scope guards. */
export type Granted = ReadonlySet<OAuthScope>;

export type BridgedTool = {
  scope: OAuthScope;
  // The route answers from a service outside the ERP (the Reddit tracker), so
  // it can't answer in tests or while that service is down.
  external?: boolean;
  def: {
    name: string;
    description: string;
    inputSchema: { type: 'object'; properties: Record<string, any>; required?: string[]; additionalProperties: false };
    annotations: { title: string; readOnlyHint: true; openWorldHint: false };
  };
  run: (r: Reader, args: Args, granted: Granted) => Promise<unknown>;
};

// The route's own request log runs in a fresh context and cannot say which
// connector or tool asked, so each read is recorded here, in the tool call's.
function audit(tool: string, clientId: string, path: string, query: Query | undefined): void {
  const { cursor: _c, ...rest } = query ?? {};
  const q = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== ''));
  auditLog.info('bridged read', { tool, clientId, path, ...(Object.keys(q).length ? { query: q } : {}) });
}

/** `body`, or a thrown message when it is past what a tool returns. */
export function withinCap<T>(body: T): T {
  const size = JSON.stringify(body)?.length ?? 0;
  if (size > MAX_RESULT_CHARS) {
    throw new Error(`the answer is ${size} characters, past the ${MAX_RESULT_CHARS} a tool returns; ` +
      'narrow it with the tool\'s filters');
  }
  return body;
}

export function readerFor(env: Env, user: User, call: { tool: string; clientId: string }): Reader {
  return {
    get: async (path, query, opts) => {
      audit(call.tool, call.clientId, path, query);
      const body = await bridgeGet(env, user, path, query);
      return opts?.cap === false ? body : withinCap(body);
    },
    list: (path, listKey, query) => {
      audit(call.tool, call.clientId, path, query);
      return bridgeList(env, user, path, listKey, query);
    },
  };
}

/** Drops `keys` from `obj` unless `granted` holds `scope`. */
export function withheld<T extends Record<string, unknown>>(
  obj: T, granted: Granted, scope: OAuthScope | OAuthScope[], keys: string[],
): T {
  const scopes = Array.isArray(scope) ? scope : [scope];
  if (scopes.some(s => granted.has(s))) return obj;
  const out: Record<string, unknown> = { ...obj };
  for (const k of keys) delete out[k];
  return out as T;
}

/** A resume point from a tool argument: a whole number, 0 when absent. */
export function offsetArg(a: Args): number {
  const v = a.offset;
  if (v === undefined || v === null || v === '') return 0;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error('offset must be the nextOffset a previous call returned');
  return n;
}

/**
 * For a route that answers its whole list at once: the rows from `offset` on,
 * as many as fit under MAX_RESULT_CHARS beside `rest`. Like bridgeList's
 * cursor, the result says whether it is whole and where to resume.
 */
export function sliceBySize(
  rest: Record<string, unknown>, listKey: string, rows: unknown[], offset: number,
): Record<string, unknown> {
  let size = JSON.stringify(rest).length;
  let end = offset;
  while (end < rows.length) {
    size += JSON.stringify(rows[end]).length + 1;
    // One row always goes out, so a call always makes progress.
    if (size > MAX_RESULT_CHARS && end > offset) break;
    end += 1;
  }
  const complete = end >= rows.length;
  return {
    ...rest,
    total: rows.length,
    count: Math.max(0, end - offset),
    complete,
    ...(complete ? {} : {
      nextOffset: end,
      note: 'Partial: the result hit its size cap. Call again with offset = nextOffset for the rest.',
    }),
    [listKey]: rows.slice(offset, end),
  };
}

export const str = (a: Args, k: string): string | undefined => {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  throw new Error(`${k} must be a string`);
};
export const flag = (a: Args, k: string, on: string): string | undefined => (a[k] === true ? on : undefined);

export const S = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra });
export const B = (description: string) => ({ type: 'boolean', description });
export const DATE = (what: string) => S(`${what}, YYYY-MM-DD`);
export const OFFSET_ARG = S('resume a partial result: the nextOffset a previous call returned');

export const PAGING_NOTE =
  'Returns the COMPLETE list: the tool follows every page itself, and `count` is the number of rows returned. ' +
  'Only if `complete` is false did it stop at its size cap; then call again passing `cursor` for the rest. ' +
  'When the user asks for all rows, show all of them.';

export const tool = (
  scope: OAuthScope, name: string, title: string, description: string,
  properties: Record<string, any>, run: BridgedTool['run'], required?: string[],
  opts: { external?: boolean } = {},
): BridgedTool => ({
  scope,
  ...(opts.external ? { external: true } : {}),
  def: {
    name,
    description: `Read-only. ${description} Requires the ${scope} scope.`,
    inputSchema: { type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false },
    annotations: { title, readOnlyHint: true, openWorldHint: false },
  },
  run,
});
