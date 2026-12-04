// MCP HTTP adapter. We speak JSON-RPC 2.0 directly over a single POST endpoint
// instead of pulling in the SDK's Streamable HTTP transport, since the tools
// don't emit server-initiated messages (no SSE upgrade needed).

import type { Context } from 'hono';
import type { Sql } from 'postgres';
import { getDb } from '../db';
import { log } from '../lib/log';
import { readPackageVersion } from '../lib/version';
import { TOOL_DEFS, callListMarketValues, callGetMarketValue, callSetMarketPrice } from './tools/market';
import {
  SELL_ORDER_TOOL_DEFS, callSearchSellableInventory, callCreateSellOrderDraft, callListSellOrders, callGetSellOrder,
} from './tools/sellOrders';
import {
  WECHAT_TOOL_DEFS, callActivity, callGetMarketDay, callLineHistory, callLinePosts, callListReportDays,
  callMarketMovers,
} from './tools/wechat';
import type { OAuthCtx, OAuthScope, Env } from '../types';
import { mcpToolCallsTotal } from '../metrics';

const mcpLog = log.child({ module: 'mcp' });

type JsonRpcReq = { jsonrpc: '2.0'; id: number | string; method: string; params?: Record<string, unknown> };

const SERVER_INFO = { name: 'recycle-erp-mcp', version: readPackageVersion() };
const CAPABILITIES = { tools: { listChanged: false } };

// Newest first. `initialize` echoes the client's version when we speak it and
// otherwise answers with our newest, letting the client decide whether to go
// on. Echoing back an unrecognised version instead would claim support we
// don't have.
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const ALL_TOOLS = [...TOOL_DEFS, ...SELL_ORDER_TOOL_DEFS, ...WECHAT_TOOL_DEFS];

type ToolCall = (sql: Sql, args: any, ctx: OAuthCtx) => Promise<unknown>;
const writeCtx = (ctx: OAuthCtx) => ({ source: `mcp:${ctx.clientId}`, actorUserId: ctx.userId });

// Single source of truth for which scope each tool requires. Drives both
// tools/list visibility and the tools/call gate, so a token only ever sees and
// invokes the tools its scopes permit.
const TOOLS: Record<string, { scope: OAuthScope; call: ToolCall }> = {
  list_market_values: { scope: 'market:read', call: (sql, args) => callListMarketValues(sql, args) },
  get_market_value: { scope: 'market:read', call: (sql, args) => callGetMarketValue(sql, args) },
  set_market_price: {
    scope: 'market:write',
    call: (sql, args, ctx) => callSetMarketPrice(sql, args, writeCtx(ctx)),
  },
  search_sellable_inventory: {
    scope: 'sellorder:read',
    call: (sql, args) => callSearchSellableInventory(sql, args),
  },
  list_sell_orders: { scope: 'sellorder:read', call: (sql, args) => callListSellOrders(sql, args) },
  get_sell_order: { scope: 'sellorder:read', call: (sql, args) => callGetSellOrder(sql, args) },
  create_sell_order_draft: {
    scope: 'sellorder:write',
    call: (sql, args, ctx) => callCreateSellOrderDraft(sql, args, writeCtx(ctx)),
  },
  wechat_list_report_days: { scope: 'wechat:read', call: (sql, args) => callListReportDays(sql, args) },
  wechat_get_market_day: { scope: 'wechat:read', call: (sql, args) => callGetMarketDay(sql, args) },
  wechat_market_movers: { scope: 'wechat:read', call: (sql, args) => callMarketMovers(sql, args) },
  wechat_get_line_history: { scope: 'wechat:read', call: (sql, args) => callLineHistory(sql, args) },
  wechat_get_line_posts: { scope: 'wechat:read', call: (sql, args) => callLinePosts(sql, args) },
  wechat_get_activity: { scope: 'wechat:read', call: (sql, args) => callActivity(sql, args) },
};

// Read only through Object.hasOwn: `name` is caller-supplied, and a plain
// lookup would resolve `toString` and friends to inherited members.
const TOOL_SCOPES: Record<string, OAuthScope> = Object.fromEntries(
  Object.entries(TOOLS).map(([name, t]) => [name, t.scope]),
);

function rpcOk(id: number | string, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}
function rpcErr(id: number | string | null, code: number, message: string, data?: unknown) {
  return { jsonrpc: '2.0', id, error: { code, message, data } };
}

export async function handleMcp(c: Context<{ Bindings: Env; Variables: any }>): Promise<Response> {
  let parsed: unknown;
  try { parsed = await c.req.json(); }
  catch {
    // Body deliberately not logged. Safe to log at all only because
    // bearerGuard fronts this route, so volume is bounded by issued tokens.
    mcpLog.warn('parse error');
    return c.json(rpcErr(null, -32700, 'parse error'));
  }

  // Batching was dropped in MCP 2025-06-18 and we never implemented it; saying
  // so beats letting an array fall through and fail as an unknown method.
  if (Array.isArray(parsed)) return c.json(rpcErr(null, -32600, 'batching is not supported'));
  const req = parsed as JsonRpcReq;
  if (typeof req?.method !== 'string') return c.json(rpcErr(null, -32600, 'invalid request'));

  // A message with no `id` is a notification — every client sends
  // notifications/initialized straight after initialize. Streamable HTTP wants
  // 202 and an empty body; the old fallthrough emitted an error object with an
  // undefined id, which isn't a valid JSON-RPC response at all.
  if (req.id === undefined || req.id === null) return c.body(null, 202);

  const sql = getDb(c.env);
  const ctx = c.get('oauthCtx') as OAuthCtx | undefined;
  const granted = new Set(ctx?.scopes ?? []);

  switch (req.method) {
    case 'initialize': {
      const asked = (req.params as any)?.protocolVersion;
      return c.json(rpcOk(req.id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(asked)
          ? asked
          : SUPPORTED_PROTOCOL_VERSIONS[0],
        serverInfo: SERVER_INFO,
        capabilities: CAPABILITIES,
      }));
    }
    case 'ping':
      return c.json(rpcOk(req.id, {}));
    case 'tools/list':
      return c.json(rpcOk(req.id, {
        tools: ALL_TOOLS.filter(t => granted.has(TOOL_SCOPES[t.name])),
      }));
    case 'tools/call': {
      const { name, arguments: args = {} } = (req.params ?? {}) as { name?: unknown; arguments?: any };
      // Only a real tool name may become a metric label: anything the caller
      // sends would otherwise mint its own Prometheus series. The type check
      // also stops a one-element array passing the lookup by key coercion.
      const known = typeof name === 'string' && Object.hasOwn(TOOL_SCOPES, name);
      const toolLabel = known ? name : 'unknown';
      try {
        if (!known) {
          mcpToolCallsTotal.inc({ tool: toolLabel, status: 'error' });
          return c.json(rpcErr(req.id, -32601, `unknown tool: ${String(name)}`));
        }
        const required = TOOL_SCOPES[name];
        if (!granted.has(required)) {
          mcpToolCallsTotal.inc({ tool: toolLabel, status: 'error' });
          return c.json(rpcErr(req.id, -32001, `insufficient_scope: ${required} required`));
        }
        const payload = await TOOLS[name].call(sql, args, ctx!);
        mcpToolCallsTotal.inc({ tool: toolLabel, status: 'ok' });
        return c.json(rpcOk(req.id, {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        }));
      } catch (e) {
        mcpToolCallsTotal.inc({ tool: toolLabel, status: 'error' });
        // The reply rides an HTTP 200 and, since the isError change below,
        // does not even carry a JSON-RPC error code — without this line a
        // broken write tool leaves no trace anywhere.
        mcpLog.child({ tool: toolLabel, clientId: ctx?.clientId }).error('tool call failed', e);
        // A tool that ran and failed is a tool *result*, not a protocol error
        // (MCP spec, Tools → Error handling): the model has to see the message
        // to correct itself. ChatGPT hands a JSON-RPC error to the model as
        // `{"type":"json_rpc_error",…}`, which reads as a dead endpoint — one
        // mistyped part number made it declare set_market_price disabled and
        // stop writing altogether.
        return c.json(rpcOk(req.id, {
          content: [{ type: 'text', text: e instanceof Error ? e.message : 'tool call failed' }],
          isError: true,
        }));
      }
    }
    default:
      return c.json(rpcErr(req.id, -32601, `unknown method: ${req.method}`));
  }
}
