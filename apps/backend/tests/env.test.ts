import { describe, it, expect } from 'vitest';
import { buildEnv } from '../src/env';
import { describeMail, mailConfig } from '../src/mail';

// Long enough for the production length floor. Test fixture only.
const PROD_SECRET = 'p'.repeat(32); // pragma: allowlist secret

// Everything a production boot needs, so each test below can knock out one.
const PROD = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://u:realpw@db/erp',
  JWT_SECRET: PROD_SECRET,
  CORS_ALLOWED_ORIGINS: 'https://app',
  OPENROUTER_API_KEY: 'k',
  OAUTH_SIGNING_KEY_CURRENT: 'x',
} as NodeJS.ProcessEnv;

describe('buildEnv', () => {
  it('maps process.env into the Env shape', () => {
    const env = buildEnv({
      DATABASE_URL: 'postgres://x',
      JWT_SECRET: 's',
      OPENROUTER_API_KEY: 'k',
      R2_BUCKET: 'b',
    } as NodeJS.ProcessEnv);
    expect(env.DATABASE_URL).toBe('postgres://x');
    expect(env.JWT_SECRET).toBe('s');
    expect(env.OPENROUTER_API_KEY).toBe('k');
    expect(env.R2_BUCKET).toBe('b');
    expect(env.JWT_ISSUER).toBe('recycle-erp');
  });

  it('throws when JWT_SECRET is missing', () => {
    expect(() => buildEnv({} as NodeJS.ProcessEnv)).toThrow(/JWT_SECRET/);
  });

  // Keys can be pasted on Settings ▸ AI models, so none is needed to boot;
  // production refuses AI reads instead of serving stub data (ai/index.ts).
  it('boots in production without any AI provider key', () => {
    const { OPENROUTER_API_KEY: _, ...noKey } = PROD;
    expect(() => buildEnv(noKey)).not.toThrow();
  });

  // An emptied Railway variable arrives as ''.
  it('reads a blank AI_MODEL or OPENROUTER_OCR_MODEL as unset', () => {
    const env = buildEnv({ ...PROD, AI_MODEL: '', OPENROUTER_OCR_MODEL: '  ' });
    expect(env.AI_MODEL).toBeUndefined();
    expect(env.OPENROUTER_OCR_MODEL).toBeUndefined();
  });

  it('boots with a malformed AI_MODEL: nothing reads it after the import', () => {
    expect(() => buildEnv({ ...PROD, AI_MODEL: 'not a model' })).not.toThrow();
  });

  it('does not throw outside production when OPENROUTER_API_KEY is missing', () => {
    expect(() => buildEnv({
      DATABASE_URL: 'postgres://x',
      JWT_SECRET: 's',
    } as NodeJS.ProcessEnv)).not.toThrow();
  });

  it('rejects the published default JWT_SECRET in production', () => {
    expect(() => buildEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://u:realpw@db/erp',
      JWT_SECRET: 'dev-jwt-secret-change-me-in-prod',
      CORS_ALLOWED_ORIGINS: 'https://app',
      OPENROUTER_API_KEY: 'k',
      OAUTH_SIGNING_KEY_CURRENT: 'x',
    } as NodeJS.ProcessEnv)).toThrow(/published default/);
  });

  it('rejects the default dev DB password in production', () => {
    expect(() => buildEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://recycle:recycle@postgres:5432/recycle_erp',
      JWT_SECRET: PROD_SECRET,
      CORS_ALLOWED_ORIGINS: 'https://app',
      OPENROUTER_API_KEY: 'k',
      OAUTH_SIGNING_KEY_CURRENT: 'x',
    } as NodeJS.ProcessEnv)).toThrow(/default dev password/);
  });

  it('rejects a JWT_SECRET under 32 bytes in production', () => {
    expect(() => buildEnv({ ...PROD, JWT_SECRET: 'p'.repeat(31) })).toThrow(/at least 32 bytes/);
  });

  it('accepts a short JWT_SECRET outside production', () => {
    expect(() => buildEnv({ DATABASE_URL: 'postgres://x', JWT_SECRET: 's' } as NodeJS.ProcessEnv))
      .not.toThrow();
  });

  it('requires PROXY_SECRET on Railway in production', () => {
    expect(() => buildEnv({ ...PROD, RAILWAY_ENVIRONMENT: 'production' })).toThrow(/PROXY_SECRET/);
    expect(() => buildEnv({ ...PROD, RAILWAY_ENVIRONMENT: 'production', PROXY_SECRET: 'x'.repeat(64) }))
      .not.toThrow();
  });

  it('does not require PROXY_SECRET off Railway (the Docker stack has no Worker)', () => {
    expect(() => buildEnv(PROD)).not.toThrow();
  });

  it('does not require PROXY_SECRET outside production', () => {
    expect(() => buildEnv({
      DATABASE_URL: 'postgres://x', JWT_SECRET: 's', RAILWAY_ENVIRONMENT: 'dev',
    } as NodeJS.ProcessEnv)).not.toThrow();
  });

  // buildEnv copies named keys; one missed there would silently drop both the
  // test-recipient list and the dev guard while every hand-built Env passes.
  it('carries the mail allow list and the Railway environment through to the mail gate', () => {
    const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 's', MAIL_USER: 'box@x.com', MAIL_PASSWORD: 'pw' };
    const dev = { ...base, RAILWAY_ENVIRONMENT_NAME: 'dev' } as NodeJS.ProcessEnv;
    expect(mailConfig(buildEnv(dev))).toBeNull();
    expect(mailConfig(buildEnv({ ...dev, MAIL_ALLOW_TO: 'me@x.com' }))?.allowTo).toEqual(['me@x.com']);
    expect(describeMail(buildEnv({ ...dev, MAIL_ALLOW_TO: 'me@x.com' }))).toEqual({ mail: 'smtp', mailRestricted: true });
    expect(mailConfig(buildEnv({ ...base, RAILWAY_ENVIRONMENT_NAME: 'production' } as NodeJS.ProcessEnv))?.allowTo).toBeNull();
  });

  it('accepts the dev defaults outside production', () => {
    expect(() => buildEnv({
      DATABASE_URL: 'postgres://recycle:recycle@127.0.0.1:5432/recycle_erp',
      JWT_SECRET: 'dev-jwt-secret-change-me-in-prod',
    } as NodeJS.ProcessEnv)).not.toThrow();
  });
});
