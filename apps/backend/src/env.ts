// Builds the app Env from process.env. Replaces Cloudflare's injected
// bindings now that the backend runs as a plain Node process.

import type { Env } from './types';
import { isModelRef } from '@recycle-erp/shared';

// Values that ship in the repo (Dockerfile ENV / .env.example). Sessions are
// HS256-signed with JWT_SECRET, so booting prod on a published value means
// anyone can mint a valid cookie for any user — refuse instead.
const KNOWN_DEFAULT_JWT_SECRETS = new Set([
  'dev-jwt-secret-change-me-in-prod',
  'dev-secret-change-me',
]);

const MIN_PROD_JWT_SECRET_BYTES = 32;

export function buildEnv(src: NodeJS.ProcessEnv = process.env): Env {
  if (!src.JWT_SECRET) throw new Error('JWT_SECRET is not configured');
  if (!src.DATABASE_URL) throw new Error('DATABASE_URL is required');
  if (src.NODE_ENV === 'production' && KNOWN_DEFAULT_JWT_SECRETS.has(src.JWT_SECRET)) {
    throw new Error('JWT_SECRET is set to a published default — set a real secret in production');
  }
  // Any captured cookie is an offline brute-force target for its HS256 key,
  // so a short secret is as good as a published one.
  if (src.NODE_ENV === 'production' && Buffer.byteLength(src.JWT_SECRET) < MIN_PROD_JWT_SECRET_BYTES) {
    throw new Error(`JWT_SECRET must be at least ${MIN_PROD_JWT_SECRET_BYTES} bytes in production`);
  }
  // The Railway origin has a public hostname, and the proxy secret is the only
  // thing that keeps callers going through the Worker. The Docker stack has no
  // Worker in front and leaves it unset.
  if (src.NODE_ENV === 'production' && src.RAILWAY_ENVIRONMENT && !src.PROXY_SECRET) {
    throw new Error('PROXY_SECRET is required when running on Railway in production');
  }
  if (src.NODE_ENV === 'production') {
    // The compose file falls back to the documented dev password when
    // POSTGRES_PASSWORD is unset; don't let that combination reach prod.
    let password: string | undefined;
    try {
      password = new URL(src.DATABASE_URL).password;
    } catch {
      // unparseable URL: let the DB driver surface it
    }
    if (password === 'recycle') {
      throw new Error('DATABASE_URL uses the default dev password in production');
    }
  }
  if (src.NODE_ENV === 'production' && !src.CORS_ALLOWED_ORIGINS) {
    throw new Error('CORS_ALLOWED_ORIGINS is required in production');
  }
  // No AI key is required to boot: keys are pasted on Settings ▸ AI models,
  // and the old AI env vars only feed the one-time import (ai/keys.ts).
  // Production never falls back to the stub's canned data; an AI read with
  // no key fails instead (ai/index.ts).
  // A blank variable (a Railway field emptied rather than deleted) means unset.
  const aiModel = src.AI_MODEL?.trim() || undefined;
  const ocrModel = src.OPENROUTER_OCR_MODEL?.trim() || undefined;
  if (aiModel !== undefined && !isModelRef(aiModel)) {
    throw new Error('AI_MODEL must be a model ref, e.g. anthropic:claude-sonnet-5-5 or openai/gpt-6-luna');
  }
  if (src.NODE_ENV === 'production' && !src.OAUTH_SIGNING_KEY_CURRENT) {
    throw new Error('OAUTH_SIGNING_KEY_CURRENT must be set in production');
  }
  if (src.FB_POOL_KEY && !/^[0-9a-fA-F]{64}$/.test(src.FB_POOL_KEY.trim())) {
    throw new Error('FB_POOL_KEY must be 64 hex characters (openssl rand -hex 32)');
  }
  if (src.EBAY_KEY && !/^[0-9a-fA-F]{64}$/.test(src.EBAY_KEY.trim())) {
    throw new Error('EBAY_KEY must be 64 hex characters (openssl rand -hex 32)');
  }
  if (src.FLEET_WORKER_TOKEN_KEY && !/^[0-9a-fA-F]{64}$/.test(src.FLEET_WORKER_TOKEN_KEY.trim())) {
    throw new Error('FLEET_WORKER_TOKEN_KEY must be 64 hex characters (openssl rand -hex 32)');
  }
  if (src.FLEET_WORKER_TOKEN_KEY_PREVIOUS && !/^[0-9a-fA-F]{64}$/.test(src.FLEET_WORKER_TOKEN_KEY_PREVIOUS.trim())) {
    throw new Error('FLEET_WORKER_TOKEN_KEY_PREVIOUS must be 64 hex characters');
  }
  // Attachments: all of R2 or none of it. Four of the five variables used
  // to fall back to the stub as quietly as none did, and every receipt and
  // photo uploaded in production was recorded as stored while its bytes went
  // nowhere. With none set, uploads refuse (r2.ts) and /api/health says so.
  if (src.NODE_ENV === 'production') {
    const r2 = ['R2_S3_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ATTACHMENTS_PUBLIC_URL'];
    const missing = r2.filter((k) => !src[k]);
    if (missing.length > 0 && missing.length < r2.length) {
      throw new Error(`R2 is partially configured: missing ${missing.join(', ')}`);
    }
  }
  return {
    DATABASE_URL: src.DATABASE_URL,
    JWT_SECRET: src.JWT_SECRET,
    JWT_ISSUER: src.JWT_ISSUER ?? 'recycle-erp',
    STUB_LOW_CONF: src.STUB_LOW_CONF,
    OPENROUTER_API_KEY: src.OPENROUTER_API_KEY,
    OPENROUTER_OCR_MODEL: ocrModel,
    ANTHROPIC_API_KEY: src.ANTHROPIC_API_KEY, // pragma: allowlist secret
    OPENAI_API_KEY: src.OPENAI_API_KEY, // pragma: allowlist secret
    AI_MODEL: aiModel,
    FB_CHAT_TELEGRAM_BOT_TOKEN: src.FB_CHAT_TELEGRAM_BOT_TOKEN, // pragma: allowlist secret
    FB_CHAT_TELEGRAM_CHAT_ID: src.FB_CHAT_TELEGRAM_CHAT_ID,
    FB_CHAT_TELEGRAM_USER_IDS: src.FB_CHAT_TELEGRAM_USER_IDS,
    WEB_LEAD_TELEGRAM_CHAT_ID: src.WEB_LEAD_TELEGRAM_CHAT_ID,
    FB_CHAT_TELEGRAM_API_ID: src.FB_CHAT_TELEGRAM_API_ID,
    FB_CHAT_TELEGRAM_API_HASH: src.FB_CHAT_TELEGRAM_API_HASH, // pragma: allowlist secret
    FB_CHAT_TELEGRAM_SESSION: src.FB_CHAT_TELEGRAM_SESSION, // pragma: allowlist secret
    FB_CHAT_TELEGRAM_ALLOW_NONPROD: src.FB_CHAT_TELEGRAM_ALLOW_NONPROD,
    TRACKER_API_URL: src.TRACKER_API_URL,
    TRACKER_API_TOKEN: src.TRACKER_API_TOKEN,
    COORDINATOR_API_URL: src.COORDINATOR_API_URL,
    COORDINATOR_API_TOKEN: src.COORDINATOR_API_TOKEN,
    FB_POOL_KEY: src.FB_POOL_KEY,
    EBAY_CLIENT_ID: src.EBAY_CLIENT_ID,
    EBAY_CLIENT_SECRET: src.EBAY_CLIENT_SECRET, // pragma: allowlist secret
    EBAY_RU_NAME: src.EBAY_RU_NAME,
    EBAY_ENV: src.EBAY_ENV,
    EBAY_KEY: src.EBAY_KEY,
    FLEET_WORKER_TOKEN_KEY: src.FLEET_WORKER_TOKEN_KEY,
    FLEET_WORKER_TOKEN_KEY_PREVIOUS: src.FLEET_WORKER_TOKEN_KEY_PREVIOUS,
    FLEET_ROLE: src.FLEET_ROLE,
    FLEET_MIRROR_URL: src.FLEET_MIRROR_URL,
    FLEET_MIRROR_CLIENT_ID: src.FLEET_MIRROR_CLIENT_ID,
    FLEET_MIRROR_CLIENT_SECRET: src.FLEET_MIRROR_CLIENT_SECRET, // pragma: allowlist secret
    FLEET_PROXY_LOOKUP_URL: src.FLEET_PROXY_LOOKUP_URL,
    FLEET_COORDINATOR_URL: src.FLEET_COORDINATOR_URL,
    FLEET_IMAGE_WORKER: src.FLEET_IMAGE_WORKER,
    COORDINATOR_ACCESS_CLIENT_ID: src.COORDINATOR_ACCESS_CLIENT_ID,
    COORDINATOR_ACCESS_CLIENT_SECRET: src.COORDINATOR_ACCESS_CLIENT_SECRET,
    SHIPPO_API_URL: src.SHIPPO_API_URL,
    SHIPPO_API_TOKEN: src.SHIPPO_API_TOKEN,
    SHIPPO_WEBHOOK_SECRET: src.SHIPPO_WEBHOOK_SECRET,
    MERCURY_API_URL: src.MERCURY_API_URL,
    MERCURY_API_TOKEN: src.MERCURY_API_TOKEN,
    PAYPAL_API_URL: src.PAYPAL_API_URL,
    PAYPAL_CLIENT_ID: src.PAYPAL_CLIENT_ID,
    PAYPAL_CLIENT_SECRET: src.PAYPAL_CLIENT_SECRET,
    BANKTX_STUB: src.BANKTX_STUB,
    MAIL_USER: src.MAIL_USER,
    MAIL_PASSWORD: src.MAIL_PASSWORD, // pragma: allowlist secret
    MAIL_QUOTES_USER: src.MAIL_QUOTES_USER,
    MAIL_QUOTES_PASSWORD: src.MAIL_QUOTES_PASSWORD, // pragma: allowlist secret
    MAIL_SMTP_HOST: src.MAIL_SMTP_HOST,
    MAIL_SMTP_PORT: src.MAIL_SMTP_PORT,
    MAIL_IMAP_HOST: src.MAIL_IMAP_HOST,
    MAIL_IMAP_PORT: src.MAIL_IMAP_PORT,
    MAIL_STUB: src.MAIL_STUB,
    MAIL_ALLOW_TO: src.MAIL_ALLOW_TO,
    RAILWAY_ENVIRONMENT_NAME: src.RAILWAY_ENVIRONMENT_NAME,
    RAILWAY_ENVIRONMENT: src.RAILWAY_ENVIRONMENT,
    RAILWAY_ENVIRONMENT_ID: src.RAILWAY_ENVIRONMENT_ID,
    R2_S3_ENDPOINT: src.R2_S3_ENDPOINT,
    R2_ACCESS_KEY_ID: src.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: src.R2_SECRET_ACCESS_KEY,
    R2_BUCKET: src.R2_BUCKET,
    R2_ATTACHMENTS_PUBLIC_URL: src.R2_ATTACHMENTS_PUBLIC_URL,
    CORS_ALLOWED_ORIGINS: src.CORS_ALLOWED_ORIGINS,
    PUBLIC_FORM_ORIGINS: src.PUBLIC_FORM_ORIGINS,
    PROXY_SECRET: src.PROXY_SECRET, // pragma: allowlist secret
    METRICS_TOKEN: src.METRICS_TOKEN, // pragma: allowlist secret
    NODE_ENV: src.NODE_ENV,
    ENABLE_DEMO_ACCOUNTS: src.ENABLE_DEMO_ACCOUNTS,
    OAUTH_ISSUER_URL: src.OAUTH_ISSUER_URL,
    OAUTH_SIGNING_KEY_CURRENT: src.OAUTH_SIGNING_KEY_CURRENT,
    OAUTH_SIGNING_KEY_PREVIOUS: src.OAUTH_SIGNING_KEY_PREVIOUS,
    OAUTH_ACCESS_TOKEN_TTL_SEC: src.OAUTH_ACCESS_TOKEN_TTL_SEC,
    OAUTH_REFRESH_TOKEN_TTL_SEC: src.OAUTH_REFRESH_TOKEN_TTL_SEC,
    OAUTH_DCR_OPEN: src.OAUTH_DCR_OPEN,
  };
}
