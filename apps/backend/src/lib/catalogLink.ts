import { randomBytes } from 'node:crypto';
import type { SqlLike } from '../db';
import { getWorkspaceSetting } from './settings';

// The public buyer catalog has one link, shared however a manager likes. Its
// token is the only thing standing between the internet and our stock list,
// so turning it off or minting a new one is how a link that went too far is
// taken back. Read on every public request, not cached: a rotated link has to
// stop working at once on every instance.

export const CATALOG_SETTING = 'public_catalog';

export type CatalogLink = { enabled: boolean; token: string };

const newToken = () => randomBytes(18).toString('base64url');

function parse(v: unknown): CatalogLink | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  return typeof o.token === 'string' && o.token && typeof o.enabled === 'boolean'
    ? { enabled: o.enabled, token: o.token }
    : null;
}

// Each change is one statement on the row, so two managers acting at once
// can't interleave a read and a blind write: a Turn off racing a New link
// keeps both, rather than bringing back the token the new link replaced.

async function read(sql: SqlLike): Promise<CatalogLink | null> {
  return parse(await getWorkspaceSetting<unknown>(sql, CATALOG_SETTING, null));
}

/** The link as stored, minting an enabled one the first time anyone asks. */
export async function getOrCreateCatalogLink(sql: SqlLike): Promise<CatalogLink> {
  const cur = await read(sql);
  if (cur) return cur;
  const minted: CatalogLink = { enabled: true, token: newToken() };
  // Two first asks at once both land on the one row the first insert made.
  await sql`
    INSERT INTO workspace_settings (key, value, updated_at)
    VALUES (${CATALOG_SETTING}, ${sql.json(minted as never)}, NOW())
    ON CONFLICT (key) DO NOTHING`;
  const now = await read(sql);
  if (now) return now;
  // A row that isn't a link at all is replaced.
  await sql`
    UPDATE workspace_settings SET value = ${sql.json(minted as never)}, updated_at = NOW()
     WHERE key = ${CATALOG_SETTING}`;
  return minted;
}

async function change(sql: SqlLike, path: 'enabled' | 'token', value: boolean | string): Promise<CatalogLink> {
  await getOrCreateCatalogLink(sql);
  const [row] = await sql<{ value: unknown }[]>`
    UPDATE workspace_settings
       SET value = jsonb_set(value, ${[path]}::text[], ${sql.json(value as never)}), updated_at = NOW()
     WHERE key = ${CATALOG_SETTING}
    RETURNING value`;
  const link = parse(row?.value);
  if (!link) throw new Error('catalog link setting is malformed');
  return link;
}

export function setCatalogLinkEnabled(sql: SqlLike, enabled: boolean): Promise<CatalogLink> {
  return change(sql, 'enabled', enabled);
}

export function rotateCatalogLink(sql: SqlLike): Promise<CatalogLink> {
  return change(sql, 'token', newToken());
}

/** True only for the current token of an enabled link. */
export async function catalogTokenValid(sql: SqlLike, token: string): Promise<boolean> {
  const cur = await read(sql);
  return !!cur && cur.enabled && cur.token === token;
}
