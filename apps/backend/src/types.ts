import type { AccessKey } from '@recycle-erp/shared';

// App configuration, built from process.env (see src/env.ts). Passed to the
// Hono app as `Bindings` so existing `c.env` / getDb(c.env) call sites work
// unchanged.

export type Env = {
  DATABASE_URL?: string;
  // Postgres pool size cap. Unset → 10 (prod default). The test harness sets it
  // low so its many parallel worker pools stay under max_connections.
  DB_POOL_MAX?: string;
  JWT_SECRET: string;
  JWT_ISSUER?: string;
  STUB_LOW_CONF?: string;
  // AI providers: keys and models are set on Settings ▸ AI models. These
  // five are read only by the one-time boot import (importEnvAiSettings in
  // ai/keys.ts) and can be deleted once it has run.
  OPENROUTER_API_KEY?: string;
  OPENROUTER_OCR_MODEL?: string;
  ANTHROPIC_API_KEY?: string;
  OPENAI_API_KEY?: string;
  AI_MODEL?: string;
  // The Facebook chat hub's Telegram setup as it was before it moved to
  // Leads ▸ Facebook ▸ Settings. These seven are read once, at boot, by
  // importEnvTelegramSettings (services/fbChatTelegramSettings.ts) and by
  // nothing else: the hub reads fb_chat_telegram_settings.
  //
  // The bot that mirrors the owner's Marketplace chats into forum topics, and
  // the supergroup it posts to. The token must be this hub's alone, because
  // getUpdates is exclusive per bot.
  FB_CHAT_TELEGRAM_BOT_TOKEN?: string;
  FB_CHAT_TELEGRAM_CHAT_ID?: string;
  // Or post as an ordinary Telegram account instead of a bot: the app's
  // api_id and api_hash from my.telegram.org and a GramJS StringSession for
  // the account. All three set wins over the bot token. The account must be
  // one nobody types in: its own messages are taken for the hub's posts.
  FB_CHAT_TELEGRAM_API_ID?: string;
  FB_CHAT_TELEGRAM_API_HASH?: string;
  FB_CHAT_TELEGRAM_SESSION?: string;
  // '1' lets the hub run outside production (services/fbChatTelegramGuard.ts).
  // Only for a test ERP whose Telegram account and group are its own.
  FB_CHAT_TELEGRAM_ALLOW_NONPROD?: string;
  // Comma-separated Telegram user ids allowed to reply. Unset: any member.
  FB_CHAT_TELEGRAM_USER_IDS?: string;
  // Where the hub posts website lead alerts (lib/webLeadAlert.ts), as the same
  // bot or account, which must be a member. Unset: the hub group's General topic.
  WEB_LEAD_TELEGRAM_CHAT_ID?: string;
  // Reddit tracker admin proxy (/api/tracker/*). Both unset → proxy answers
  // 501 so the UI can show a "not configured" state instead of erroring.
  TRACKER_API_URL?: string;
  TRACKER_API_TOKEN?: string;
  // Facebook fleet console facade (/api/coordinator/*). Both unset → proxy
  // answers 501, same "not configured" contract as the tracker proxy.
  COORDINATOR_API_URL?: string;
  COORDINATOR_API_TOKEN?: string;
  // Cloudflare Access service token guarding the facade's tunnel hostname.
  // Optional: without them the proxy still works against an unguarded URL.
  COORDINATOR_ACCESS_CLIENT_ID?: string;
  COORDINATOR_ACCESS_CLIENT_SECRET?: string;
  // Seals the Facebook account pool's credentials (lib/sealed.ts): 64 hex
  // chars. Unset in production disables the pool routes (503), nothing else.
  FB_POOL_KEY?: string;
  // eBay seller connection (src/ebay/). All three of CLIENT_ID, CLIENT_SECRET
  // and RU_NAME unset leaves the eBay sync off ("not configured"); EBAY_ENV is
  // 'sandbox' (default) or 'production'. EBAY_KEY (64 hex chars) seals the
  // stored refresh token; unset in production answers 503 on the connection.
  EBAY_CLIENT_ID?: string;
  EBAY_CLIENT_SECRET?: string;
  EBAY_RU_NAME?: string;
  EBAY_ENV?: string;
  EBAY_KEY?: string;
  // Signs the fleet's worker tokens (src/fleet/auth.ts): 64 hex chars. Unset in
  // production answers 401 on the worker routes, nothing else; dev derives one.
  FLEET_WORKER_TOKEN_KEY?: string;
  /** The key before the last rotation; tokens it signed verify until their next heartbeat re-signs them. */
  FLEET_WORKER_TOKEN_KEY_PREVIOUS?: string;
  // Which part of the fleet this instance serves (src/fleet/). Unset is all of
  // it; 'manager-only' leaves the scheduler tick to the instance serving workers;
  // 'mirror' serves none of it: the fleet runs on another ERP and this database
  // holds a copy, so pages read and nothing writes (fleet/auth.ts mirrorGate).
  FLEET_ROLE?: string;
  // On a mirror, the ERP the fleet runs on and a service client there holding
  // fleet:read: the pages' reads are answered from it live rather than from the
  // nightly copy (fleet/mirror.ts). Unset reads the copy.
  FLEET_MIRROR_URL?: string;
  FLEET_MIRROR_CLIENT_ID?: string;
  FLEET_MIRROR_CLIENT_SECRET?: string;
  // Where a proxy health probe asks for its exit (fleet/proxyProbe.ts); unset is
  // ipinfo.io. Tests point it at a local server.
  FLEET_PROXY_LOOKUP_URL?: string;
  // What a claim hands every fleet worker: the Python coordinator it posts
  // listings to, and the worker image hosts start before the first release.
  FLEET_COORDINATOR_URL?: string;
  FLEET_IMAGE_WORKER?: string;
  // Shippo tracking (tracking only — never buys labels). Unset means tracking
  // is a stub that never ticks.
  SHIPPO_API_URL?: string;
  SHIPPO_API_TOKEN?: string;
  // The credential in the webhook URL. Unset makes the receiver answer 404.
  SHIPPO_WEBHOOK_SECRET?: string;
  // Bank-transaction sync (manager Payments page). A source with no keys is
  // reported as "not configured" — there is NO silent stub fallback here.
  // BANKTX_STUB=1 explicitly opts into deterministic canned data for dev.
  // API_URL overrides exist for tests; defaults are the live endpoints.
  MERCURY_API_URL?: string;
  MERCURY_API_TOKEN?: string;
  PAYPAL_API_URL?: string;
  PAYPAL_CLIENT_ID?: string;
  PAYPAL_CLIENT_SECRET?: string;
  BANKTX_STUB?: string;
  // The shared company mailbox that web-submission replies go out from and
  // come back to (src/mail/). Dark until both USER and PASSWORD are set; hosts
  // and ports default to Lark's. MAIL_STUB=1 turns sending on against a
  // capture transport (and `fail` makes every send throw) with no IMAP poll.
  MAIL_USER?: string;
  MAIL_PASSWORD?: string;
  // recycleservers.com quotes' own box; they share MAIL_USER until both are set.
  MAIL_QUOTES_USER?: string;
  MAIL_QUOTES_PASSWORD?: string;
  MAIL_SMTP_HOST?: string;
  MAIL_SMTP_PORT?: string;
  MAIL_IMAP_HOST?: string;
  MAIL_IMAP_PORT?: string;
  MAIL_STUB?: string;
  // Comma-separated test recipients (addresses, or `@domain`); set, the server
  // mails no one else. Required for mail on any non-production Railway env.
  MAIL_ALLOW_TO?: string;
  // Injected by Railway; mail's dev guard reads which environment this is.
  RAILWAY_ENVIRONMENT_NAME?: string;
  RAILWAY_ENVIRONMENT?: string;
  RAILWAY_ENVIRONMENT_ID?: string;
  // Cloudflare R2 via its S3-compatible API. When any of endpoint / key /
  // secret / bucket is missing, uploadAttachment returns a stub (dev/tests).
  R2_S3_ENDPOINT?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET?: string;
  R2_ATTACHMENTS_PUBLIC_URL?: string;
  // Comma-separated list of origins allowed to make credentialed CORS
  // requests. Unset = loopback-only (dev); set it in production to the real
  // frontend origin(s).
  CORS_ALLOWED_ORIGINS?: string;
  // The marketing sites whose forms post to /api/public/{intake,quote}.
  // Comma-separated; a built-in list when unset.
  PUBLIC_FORM_ORIGINS?: string;
  // Shared secret that the Cloudflare Worker injects (X-Proxy-Secret) on every
  // proxied request. When set, the backend refuses requests that don't carry
  // it — so the public Railway origin can't be hit directly, only via the
  // Worker. Unset disables the gate (Docker stack / local dev). See index.ts.
  PROXY_SECRET?: string;
  // Bearer the Prometheus scraper presents on GET /metrics. Production serves
  // no metrics without it; elsewhere an unset token leaves /metrics open.
  METRICS_TOKEN?: string;
  // 'production' locks down dev-only conveniences (e.g. the demo-accounts
  // login picker). Sourced from process.env.NODE_ENV.
  NODE_ENV?: string;
  // Explicit opt-in to expose /api/auth/demo-accounts even in production.
  ENABLE_DEMO_ACCOUNTS?: string;
  // OAuth 2.1 AS for the market-value MCP read + scraper write surfaces.
  OAUTH_ISSUER_URL?: string;
  OAUTH_SIGNING_KEY_CURRENT?: string;
  OAUTH_SIGNING_KEY_PREVIOUS?: string;
  OAUTH_ACCESS_TOKEN_TTL_SEC?: string;
  OAUTH_REFRESH_TOKEN_TTL_SEC?: string;
  OAUTH_DCR_OPEN?: string;
};

// 'ebay' sees only the eBay desk; authMiddleware denies it everything else.
export type Role = 'manager' | 'purchaser' | 'ebay';

export type User = {
  id: string;
  email: string;
  name: string;
  initials: string;
  role: Role;
  team: string | null;
  language: 'en' | 'zh';
  defaultWarehouseId: string | null;
  preferences: Record<string, unknown>;
  // The role's editable row. `role` above is derived from it in the database:
  // a custom role reads as 'purchaser' there, never 'manager'.
  roleId: string;
  roleName: string;
  // What the member holds: the role's set plus their own extras
  // (lib/access.ts). Ask can() and canRead(), not the arrays.
  access: AccessKey[];
  // What reads are answered by: `access`, or the previewed role's own set.
  viewAccess: AccessKey[];
  // The role a manager is looking at the app as.
  preview: { id: string; name: string } | null;
  // `ebay.view` on a purchaser-typed member, for bundles older than `access`.
  ebayAccess: boolean;
};

export type LineCategory = 'RAM' | 'SSD' | 'HDD' | 'Other';

// Order is wire-visible: discovery's scopes_supported and the default grant
// when a client registers without asking for any.
export const OAUTH_SCOPES = [
  'market:read',
  'market:write',
  'sellorder:read',
  'sellorder:write',
  'wechat:read',
  'wechat:write',
  'finance:read',
  'po:read',
  'inventory:read',
  'crm:read',
  'leads:read',
  'ops:read',
  'erp:sql',
  'fleet:read',
  'pool:write',
  'fbchat:write',
] as const;

export type OAuthScope = typeof OAUTH_SCOPES[number];

export type OAuthCtx = {
  clientId: string;
  userId: string | null;   // null for client_credentials grant
  scopes: OAuthScope[];
  jti: string;
};
