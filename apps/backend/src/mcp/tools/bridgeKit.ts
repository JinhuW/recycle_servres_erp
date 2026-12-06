// What every bridged tool file shares: the registry entry's shape, the reader
// a tool reads through, and the schema/argument helpers. Kept apart from the
// registry (bridged.ts) so the per-domain files can import it without a cycle.

import type { OAuthScope, User, Env } from '../../types';
import { bridgeGet, bridgeList } from '../bridge';

export type Args = Record<string, unknown>;
export type Reader = {
  get: (path: string, query?: Record<string, string | undefined>) => Promise<any>;
  list: (path: string, listKey: string, query?: Record<string, string | undefined>) => Promise<any>;
};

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
  run: (r: Reader, args: Args) => Promise<unknown>;
};

export function readerFor(env: Env, user: User): Reader {
  return {
    get: (path, query) => bridgeGet(env, user, path, query),
    list: (path, listKey, query) => bridgeList(env, user, path, listKey, query),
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
