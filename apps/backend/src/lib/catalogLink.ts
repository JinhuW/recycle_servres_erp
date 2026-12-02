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

async function save(sql: SqlLike, link: CatalogLink): Promise<CatalogLink> {
  await sql`
    INSERT INTO workspace_settings (key, value, updated_at)
    VALUES (${CATALOG_SETTING}, ${sql.json(link as never)}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
  return link;
}

/** The link as stored, minting an enabled one the first time anyone asks. */
export async function getOrCreateCatalogLink(sql: SqlLike): Promise<CatalogLink> {
  const cur = parse(await getWorkspaceSetting<unknown>(sql, CATALOG_SETTING, null));
  return cur ?? save(sql, { enabled: true, token: newToken() });
}

export async function setCatalogLinkEnabled(sql: SqlLike, enabled: boolean): Promise<CatalogLink> {
  const cur = await getOrCreateCatalogLink(sql);
  return save(sql, { ...cur, enabled });
}

export async function rotateCatalogLink(sql: SqlLike): Promise<CatalogLink> {
  const cur = await getOrCreateCatalogLink(sql);
  return save(sql, { enabled: cur.enabled, token: newToken() });
}

/** True only for the current token of an enabled link. */
export async function catalogTokenValid(sql: SqlLike, token: string): Promise<boolean> {
  const cur = parse(await getWorkspaceSetting<unknown>(sql, CATALOG_SETTING, null));
  return !!cur && cur.enabled && cur.token === token;
}
