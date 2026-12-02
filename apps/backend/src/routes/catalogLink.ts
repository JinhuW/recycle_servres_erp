// The manager's side of the public buyer catalog: the one shareable link.
// GET hands it out (minting it the first time), so sharing is a single click.

import { Hono } from 'hono';
import { authMiddleware } from '../auth';
import { getDb } from '../db';
import { requireManager } from '../lib/role';
import { getOrCreateCatalogLink, rotateCatalogLink, setCatalogLinkEnabled } from '../lib/catalogLink';
import type { Env, User } from '../types';

const catalogLink = new Hono<{ Bindings: Env; Variables: { user: User } }>()
  .use('*', authMiddleware)
  .use('*', requireManager);

catalogLink.get('/', async (c) => c.json(await getOrCreateCatalogLink(getDb(c.env))));

catalogLink.patch('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { enabled?: unknown } | null;
  if (!body || typeof body.enabled !== 'boolean') return c.json({ error: 'enabled must be true or false' }, 400);
  return c.json(await setCatalogLinkEnabled(getDb(c.env), body.enabled));
});

catalogLink.post('/rotate', async (c) => c.json(await rotateCatalogLink(getDb(c.env))));

export default catalogLink;
