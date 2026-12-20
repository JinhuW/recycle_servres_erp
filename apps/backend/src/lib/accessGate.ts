// One check in front of every signed-in call: which accesses open which paths.
// authMiddleware runs it, so a route added without a rule here is refused
// rather than open. The handlers keep their own checks; this only decides
// whether a call gets as far as them.

import type { Context } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { AccessGateMode, AccessKey } from '@recycle-erp/shared';
import type { SqlLike } from '../db';
import { accessGateRefusalsTotal } from '../metrics';
import type { Env, User } from '../types';
import { heldFor, isRead } from './access';
import { log } from './log';
import { getWorkspaceSetting } from './settings';

export type GateRule = {
  path: string;
  methods?: 'read' | 'write';
  // Any one of the keys opens it. 'shared' is every signed-in member; 'home'
  // is everyone but someone whose only access is the eBay desk.
  any: readonly AccessKey[] | 'shared' | 'home';
  // Judged by what the caller holds even for a read: a preview doesn't reach it.
  own?: true;
};

const PRICED: readonly AccessKey[] = ['market.view', 'orders.view', 'inventory.view', 'sellorders.view'];

export const GATE_RULES: readonly GateRule[] = [
  { path: '/api/me', any: 'shared' },
  { path: '/api/lookups', any: 'shared' },
  { path: '/api/notifications', any: 'shared' },
  { path: '/api/members/names', any: 'shared' },
  { path: '/api/client-errors', any: 'shared' },
  { path: '/api/client-timings', any: 'shared' },
  { path: '/api/workspace', methods: 'read', any: 'shared' },
  { path: '/api/warehouses', methods: 'read', any: 'shared' },

  { path: '/api/home', any: 'home' },
  // Approving a connector. Its scopes are cut to the member's accesses there,
  // and what it is granted is theirs, not a previewed role's.
  { path: '/oauth/authorize', any: 'home', own: true },

  { path: '/api/dashboard', any: ['analysis.view'] },
  { path: '/api/orders', any: ['orders.view'] },
  { path: '/api/packages', any: ['orders.view'] },
  { path: '/api/scan', any: ['orders.view'] },
  { path: '/api/market', any: ['market.view'] },
  { path: '/api/market/lookup', any: ['market.view', 'orders.view', 'inventory_costs.view', 'sellorders.view'] },
  { path: '/api/market/chips', any: PRICED },
  { path: '/api/market/parts', any: PRICED },
  { path: '/api/categories', methods: 'read', any: PRICED },
  { path: '/api/item-types', any: PRICED },
  { path: '/api/inventory', any: ['inventory.view', 'orders.view'] },
  { path: '/api/inventory/data', any: ['inventory_data.view'] },
  { path: '/api/inventory/transfer-orders', any: ['transfers.view'] },
  { path: '/api/inventory/transfer', any: ['transfers.view'] },
  { path: '/api/catalog-link', any: ['inventory.view'] },
  { path: '/api/sell-orders', any: ['sellorders.view'] },
  { path: '/api/customers', methods: 'read', any: ['sellorders.view', 'inventory.view', 'settings.manage'] },
  { path: '/api/after-sales', any: ['aftersales.view'] },
  { path: '/api/after-sales/by-order', any: ['aftersales.view', 'orders.view'] },
  { path: '/api/ebay', any: ['ebay.view'] },
  { path: '/api/ebay/connection', any: ['settings.manage'] },
  { path: '/api/ebay/price-keys', any: ['settings.manage'] },
  { path: '/api/ebay/sold-price-key', any: ['settings.manage'] },
  { path: '/api/ebay/oauth', any: ['settings.manage'] },
  // A browser landing from eBay: it checks the session and the role itself, so
  // that a refusal goes back to the page instead of reading as signed out.
  { path: '/api/ebay/oauth/callback', any: 'shared' },
  { path: '/api/ebay/sync', any: ['settings.manage'] },
  { path: '/api/suppliers', any: ['clients.view', 'orders.view'] },
  { path: '/api/actions', any: ['actions.view'] },
  { path: '/api/leads/reddit', any: ['leads_reddit.view'] },
  { path: '/api/web-submissions', any: ['leads_website.view'] },
  { path: '/api/fb-chat', any: ['leads_facebook.view'] },

  { path: '/api/activity', any: ['activity.view'] },
  { path: '/api/wechat-market', any: ['wechat.view'] },
  { path: '/api/tracker', any: ['tracker.view'] },
  { path: '/api/bank-transactions', any: ['payments.view'] },
  { path: '/api/internal-transactions', any: ['payments.view'] },
  { path: '/api/accounting', any: ['rmb.view'] },
  {
    path: '/api/workspace/fx-rates', methods: 'read',
    any: ['sellorders.view', 'aftersales.view', 'inventory.view', 'rmb.view', 'settings.manage'],
  },
  { path: '/api/facebook-pool', any: ['fleet.view'] },
  { path: '/api/coordinator', any: ['fleet.control'] },
  { path: '/api/fleet', any: ['fleet.control'] },

  { path: '/api/workspace', methods: 'write', any: ['settings.manage'] },
  { path: '/api/warehouses', methods: 'write', any: ['settings.manage'] },
  { path: '/api/customers', methods: 'write', any: ['settings.manage'] },
  { path: '/api/categories', methods: 'write', any: ['settings.manage'] },
  { path: '/api/ai', any: ['settings.manage'] },
  { path: '/api/members', any: ['access.manage'] },
  { path: '/api/roles', any: ['access.manage'] },
  { path: '/api/oauth/clients', any: ['access.manage'] },
];

// The first match is the one that applies: longest path, then a rule for this
// kind of call before one for any.
const BY_PRECEDENCE = [...GATE_RULES].sort((a, b) =>
  b.path.length - a.path.length || Number(!!b.methods) - Number(!!a.methods));

export function ruleFor(method: string, path: string): GateRule | null {
  const kind = isRead(method) ? 'read' : 'write';
  return BY_PRECEDENCE.find((r) =>
    (!r.methods || r.methods === kind) && (path === r.path || path.startsWith(`${r.path}/`))) ?? null;
}

function ruleAllows(rule: GateRule, user: User, method: string): boolean {
  if (rule.any === 'shared') return true;
  const held = rule.own ? user.access : heldFor(user, method);
  if (rule.any === 'home') return !(held.length === 1 && held[0] === 'ebay.view');
  return rule.any.some((key) => held.includes(key));
}

export function gateAllows(user: User, method: string, path: string): boolean {
  const rule = ruleFor(method, path);
  return rule !== null && ruleAllows(rule, user, method);
}

// The pattern of the handler that will answer, not the URL: however the caller
// spelled the path, and whatever it put where an id goes (a lot called
// 'data'), the rule is the one for the code that runs. Middleware is
// registered as ALL; with no handler behind it, its own pattern stands in and
// the answer is a 404 at most.
function routedPath(c: Context): string {
  const routes = matchedRoutes(c);
  return (routes.find((r) => r.method !== 'ALL') ?? routes.at(-1)!).path;
}

export type GateMode = AccessGateMode;

const MODE_TTL_MS = 30_000;
let known: { mode: GateMode; expiresAt: number } | null = null;
let reading: Promise<GateMode> | null = null;
// Bumped on a change, so a read that started before it can't cache the old mode.
let generation = 0;

export function forgetGateMode(): void {
  generation++;
  known = null;
  reading = null;
}

/** The stored mode, past the cache: what a write that depends on it must read. */
export async function storedGateMode(sql: SqlLike): Promise<GateMode> {
  return (await getWorkspaceSetting<unknown>(sql, 'access_gate', 'log')) === 'enforce' ? 'enforce' : 'log';
}

/** workspace_settings.access_gate; 'log' until a manager turns refusing on. */
export function gateMode(sql: SqlLike): Promise<GateMode> {
  if (known && Date.now() < known.expiresAt) return Promise.resolve(known.mode);
  return (reading ??= readMode(sql, generation));
}

async function readMode(sql: SqlLike, gen: number): Promise<GateMode> {
  let mode: GateMode;
  let keep = true;
  try {
    mode = await storedGateMode(sql);
  } catch (e) {
    // With nothing known the guess isn't kept, so the next request asks again.
    keep = known !== null;
    mode = known?.mode ?? 'log';
    log.warn('could not read the access gate mode', { mode, error: e instanceof Error ? e.message : String(e) });
  }
  if (gen === generation) {
    if (keep) known = { mode, expiresAt: Date.now() + MODE_TTL_MS };
    reading = null;
  }
  return mode;
}

/** Whether the call may go on to its handler. */
export function passesGate(c: Context<{ Bindings: Env; Variables: { user: User } }>, mode: GateMode): boolean {
  const user = c.var.user;
  const { method } = c.req;
  const route = routedPath(c);
  if (gateAllows(user, method, route)) return true;
  accessGateRefusalsTotal.inc({ mode });
  if (mode === 'enforce') return false;
  const rule = ruleFor(method, route);
  log.warn('access gate would refuse', {
    rule: rule?.path ?? null,
    ...(!rule && { route }),
    method,
    roleId: user.roleId,
    ...(user.preview && { previewing: true }),
  });
  return true;
}
