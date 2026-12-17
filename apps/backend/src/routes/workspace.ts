import { Hono } from 'hono';
import { getDb } from '../db';
import { SAFE_UPLOAD_MIME, UPLOAD_HARD_CAP_BYTES } from '../lib/settings';
import type { Env, User } from '../types';
import { isPoAiReviewSetting } from '../services/poAiReview';
import { AI_PROVIDER_LABELS, isAiModelsSetting, parseModelRef } from '@recycle-erp/shared';
import { lockAiConfig, readKeysFresh } from '../ai/keys';
import { invalidateAiModelsSetting } from '../ai/llm';

const workspace = new Hono<{ Bindings: Env; Variables: { user: User } }>();

// Keys the backend's pricing/upload math reads. A bad type/range here silently
// corrupts maxBuy / margin gates / upload limits, so these are validated.
// Free-form keys (currency, timezone, …) stay unconstrained.
const isFrac = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1;
const KNOWN_SETTINGS: Record<string, (v: unknown) => boolean> = {
  upload_max_bytes: v =>
    typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= UPLOAD_HARD_CAP_BYTES,
  // Restrict to the SAFE_UPLOAD_MIME allowlist — uploads land in a public R2
  // bucket served with the declared Content-Type, so allowing image/svg+xml
  // or text/html would open a stored-XSS hole. The default set covers PDFs +
  // raster images; a workspace may narrow further but never widen.
  upload_allowed_mime: v =>
    Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string' && SAFE_UPLOAD_MIME.has(x)),
  low_margin_floor: isFrac,
  target_margin: isFrac,
  category_default_margin: v => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  po_ai_review: isPoAiReviewSetting,
  ai_models: isAiModelsSetting,
  // Written once by the boot import (ai/keys.ts); never by a PATCH, which
  // could otherwise make the next boot import a removed key again.
  ai_env_imported: () => false,
  // The buyer catalog link: its own routes mint, switch and rotate it.
  public_catalog: () => false,
  // Whether the access gate refuses or only logs (lib/accessGate.ts).
  access_gate: () => false,
};

// Most settings expose internal pricing/margin/upload config and stay
// manager-only. These few are display thresholds the purchaser SPA reads at
// boot (lib/workspace.ts) — blanket-403ing them didn't hide anything sensitive,
// it just silently pinned purchasers to the SPA's hardcoded fallbacks while
// managers saw the configured values. Add a key here only if a non-manager
// screen actually renders it.
const PURCHASER_VISIBLE_SETTINGS = new Set(['low_health_pct']);

workspace.get('/', async (c) => {
  const sql = getDb(c.env);
  const rows = await sql<{ key: string; value: unknown }[]>`SELECT key, value FROM workspace_settings`;
  const isManager = c.var.user.role === 'manager';
  const settings: Record<string, unknown> = {};
  for (const r of rows) {
    if (isManager || PURCHASER_VISIBLE_SETTINGS.has(r.key)) settings[r.key] = r.value;
  }
  return c.json({ settings });
});

workspace.patch('/', async (c) => {
  if (c.var.user.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'body required' }, 400);
  for (const [k, v] of Object.entries(body)) {
    const check = KNOWN_SETTINGS[k];
    if (check && !check(v)) {
      return c.json({ error: `invalid value for ${k}` }, 400);
    }
  }
  // A model whose provider has no key would fail every call it serves; say so
  // now rather than at the next scan, or at a PO review that runs without AI.
  const refs = [
    ...Object.values((body.ai_models ?? {}) as Record<string, unknown>),
    (body.po_ai_review as { model?: unknown } | undefined)?.model,
  ].filter((r): r is string => typeof r === 'string' && r !== '');

  const sql = getDb(c.env);
  // All-or-nothing: a multi-key PATCH must not leave settings half-applied
  // if one upsert fails midway. The key check reads the table, not the
  // cache, under the lock a key change takes, so the two can't cross.
  const keyless = await sql.begin(async (tx) => {
    // Locked even with no ref to check: a key save re-pins ai_models from a
    // read taken under this lock, and would undo a reset to default made
    // between its read and its write.
    if ('ai_models' in body || 'po_ai_review' in body) await lockAiConfig(tx);
    if (refs.length > 0) {
      const keys = await readKeysFresh(tx, c.env);
      const bad = refs.find((ref) => !keys[parseModelRef(ref).provider]);
      if (bad) return bad;
    }
    for (const [k, v] of Object.entries(body)) {
      await tx`
        INSERT INTO workspace_settings (key, value, updated_at)
        VALUES (${k}, ${tx.json(v as never)}, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
      `;
    }
    return null;
  });
  if (keyless) {
    const p = parseModelRef(keyless).provider;
    return c.json({ error: `No ${AI_PROVIDER_LABELS[p]} API key is set, so ${keyless} can't be used` }, 400);
  }
  if ('ai_models' in body) invalidateAiModelsSetting();
  return c.json({ ok: true });
});

export default workspace;
