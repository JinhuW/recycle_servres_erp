// Node entry point. Serves the existing Hono app with @hono/node-server,
// injecting an Env built from process.env in place of Cloudflare bindings.
// @hono/node-server otherwise passes Node's req/res as `env`, which would
// shadow our config — so we pass buildEnv() explicitly per request.

import '../scripts/load-env.mjs';
import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import app from './index';
import { buildEnv } from './env';
import { closeSharedDb, getDb } from './db';
import { closeSqlReaders } from './mcp/tools/sql';
import { startFxRefreshLoop } from './lib/fx';
import { log } from './lib/log';
import { onShutdown } from './lib/shutdown';
import { startPackageTrackingLoop } from './shipping/track';
import { startBankSyncLoop } from './banktx/sync';
import { startEbaySyncLoop } from './ebay/sync';
import { startSoldPriceLoop } from './ebay/soldPrices';
import { startWebSubmissionPurgeLoop } from './lib/webSubmissionPurge';
import { startWechatRamLoop } from './lib/wechatRam';
import { attachVncBridge, closeVncBridges } from './vncBridge';
import { startMailInboxLoop } from './mail/inbox';
import { freezeLegacySellNumbers } from './services/sellOrderNumbers';
import { importEnvAiSettings } from './ai/keys';
import { startPoAiReviewLoop } from './services/poAiReview';
import { startFbPoolAliveCheckLoop } from './services/fbPoolAliveCheck';
import { startFleetSchedulerLoop } from './fleet/scheduler';
import { startProxyHealthLoop } from './fleet/proxyHealth';
import { startFleetRelayLease } from './fleet/vnc';
import { setPollsDraining } from './fleet/claim';
import { kickFbChatTelegram, startFbChatTelegramLoop } from './services/fbChatTelegram';
import { importEnvTelegramSettings } from './services/fbChatTelegramSettings';
import { startFbChatPhotoSweepLoop } from './services/fbChatMediaFetch';

const env = buildEnv();
const port = Number(process.env.PORT ?? 8787);

// Sell-order #s are stored since 0170; this freezes the ones every older order
// showed — numbers already written on items — before any request can save it.
// A failure stops the boot rather than serve orders that read unnumbered.
const frozen = await freezeLegacySellNumbers(getDb(env));
if (frozen) log.info('sell-order numbers frozen', { orders: frozen });

// The old AI env vars, moved into the database once. Awaited, so no loop or
// request reads an empty key table and caches it; the tracker push it makes
// runs behind the listener. It never throws.
await importEnvAiSettings(env, { awaitPush: false });

// The old Telegram env vars, moved into the database once. Awaited: the hub's
// loop below reads only the database, and must not start before this has
// written it. Database only, so it holds the listener up for milliseconds.
await importEnvTelegramSettings(env);

const loops = [
  startFxRefreshLoop(getDb(env)),
  startPackageTrackingLoop(getDb(env), env),
  startBankSyncLoop(env),
  startEbaySyncLoop(env),
  startSoldPriceLoop(env),
  startWebSubmissionPurgeLoop(getDb(env), env),
  startWechatRamLoop(getDb(env)),
  startMailInboxLoop(getDb(env), env),
  startPoAiReviewLoop(getDb(env), env),
  startFbPoolAliveCheckLoop(getDb(env), env),
  startFleetSchedulerLoop(getDb(env), env),
  startProxyHealthLoop(getDb(env), env),
  // The fleet VNC relay pairs sockets in memory: one instance serves it.
  startFleetRelayLease(getDb(env)),
  startFbChatTelegramLoop(env),
  startFbChatPhotoSweepLoop(getDb(env), env, kickFbChatTelegram),
  { stop: () => setPollsDraining(true) },
];

const server = serve({ fetch: (request) => app.fetch(request, env), port }, (info) => {
  log.info('recycle-erp-backend listening', { port: info.port });
});

// The only WebSocket the backend serves: the Facebook fleet's VNC viewer,
// relayed to the rs-console facade (see vncBridge.ts).
attachVncBridge(server as Server, app, env);

// Railway sends SIGKILL when its draining window ends, so hardMs has to stay
// under that window for the exit to be ours. It is the backend service's
// `drainingSeconds`, set to 30 on prod and dev.
const shutdown = onShutdown({
  server: server as Server,
  loops,
  // The erp:sql reader pool (mcp/tools/sql.ts) is the one other pool.
  closeDb: async () => { await Promise.all([closeSharedDb(), closeSqlReaders()]); },
  graceMs: 20_000,
  hardMs: 25_000,
});
// A relayed VNC socket never ends on its own, and an upgraded socket is no
// longer an HTTP connection closeAllConnections() can cut — so the viewers are
// told to go first, and server.close() is not left waiting on them.
process.once('SIGTERM', () => { closeVncBridges(); void shutdown('SIGTERM'); });
process.once('SIGINT', () => { closeVncBridges(); void shutdown('SIGINT'); });
