// Settings ▸ Roles. The gate (lib/accessGate.ts) covers these paths too, but
// it only logs until a manager turns it on, and this is where they do.

import { Hono } from 'hono';
import { getDb } from '../db';
import { requireAccess } from '../lib/access';
import { answerRefusal, jsonBody } from '../lib/accessRefusal';
import { createRole, deleteRole, editRole, listRoles, roleHistory, setGateMode } from '../services/roles';
import type { Env, User } from '../types';

const roles = new Hono<{ Bindings: Env; Variables: { user: User } }>();

roles.use('*', requireAccess('access.manage'));

roles.get('/', async (c) => c.json(await listRoles(getDb(c.env))));

roles.post('/', (c) => answerRefusal(c, async () =>
  c.json(await createRole(getDb(c.env), await jsonBody(c), c.var.user.id), 201)));

roles.put('/mode', (c) => answerRefusal(c, async () => {
  await setGateMode(getDb(c.env), (await jsonBody(c)).mode, c.var.user.id);
  return c.json({ ok: true });
}));

roles.patch('/:id', (c) => answerRefusal(c, async () => {
  await editRole(getDb(c.env), c.req.param('id'), await jsonBody(c), c.var.user.id);
  return c.json({ ok: true });
}));

roles.delete('/:id', (c) => answerRefusal(c, async () => {
  await deleteRole(getDb(c.env), c.req.param('id'), c.var.user.id);
  return c.json({ ok: true });
}));

roles.get('/:id/history', async (c) =>
  c.json({ items: await roleHistory(getDb(c.env), c.req.param('id')) }));

export default roles;
