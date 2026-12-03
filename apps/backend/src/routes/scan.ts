import { Hono } from 'hono';
import { getDb } from '../db';
import { uploadAttachment } from '../r2';
import { scanLabel } from '../ai';
import { extractPaypalTxn } from '../ai/paypal';
import { extractSerial } from '../ai/serial';
import { normalizeFields } from '../ai/normalize';
import { EXPECTED_FIELDS_BY_CATEGORY } from '../ai/prompts';
import { reconcileRamScan } from '@recycle-erp/shared';
import { appendErrorRecord, redactSensitivePath, redactSensitiveQuery } from '../lib/error-log';
import { log } from '../lib/log';
import { createRateLimiter } from '../lib/rate-limit';
import { getUploadLimits } from '../lib/settings';
import type { Env, LineCategory, User } from '../types';

const scan = new Hono<{ Bindings: Env; Variables: { user: User; requestId: string } }>();

const scanLog = log.child({ module: 'scan' });

// Per-user sliding-window rate limit: max 20 scans per 60-second window.
// One limiter for every scan kind — same user, same abuse surface.
const rateLimited = createRateLimiter(60_000, 20);

// A scan the pipeline never completed. The user is told to try again and then
// to escalate, so leave the operator something to find when they do: one
// record in the same sink as the partial-fill warnings, carrying who hit it
// and what actually failed.
//
// `stage` matters more than it looks. Both failures reach the warehouse as the
// same "scanning is unavailable" banner — nothing they can do differs — so the
// record is the only place the two are told apart, and an operator who greps
// this file after an R2 outage must not be sent to check the AI keys.
type ScanStage = 'ocr' | 'upload';
type ScanCtx = { var: { requestId?: string }; req: { method: string; url: string } };

// The provider turning the picture away, or the phone hanging up mid-upload:
// nothing here is broken, and the user is already told to try again. Kept
// out of the error level so that level stays a list of things to fix.
const NOT_OURS = /not a valid image|invalid image|could not process image|unsupported image|image.*(too large|too small)|Request aborted/i;

function logScanFailure(
  c: ScanCtx, u: User, kind: 'label' | 'payment' | 'serial', stage: ScanStage, e: unknown,
): void {
  const what = stage === 'upload' ? 'image upload (R2)' : 'OCR';
  const level = NOT_OURS.test(e instanceof Error ? e.message : String(e)) ? 'warn' : 'error';
  scanLog.child({ kind, stage })[level]('scan failed', e);
  const dir = process.env.ERROR_LOG_DIR;
  if (!dir) return;
  const url = new URL(c.req.url);
  void appendErrorRecord(dir, {
    ts: new Date().toISOString(),
    requestId: c.var.requestId ?? 'unknown',
    level: 'error',
    method: c.req.method,
    path: redactSensitivePath(url.pathname),
    query: redactSensitiveQuery(url.search),
    userId: u.id,
    userEmail: u.email,
    message: `${kind} ${what} failed: ${e instanceof Error ? e.message : String(e)}`,
    stack: e instanceof Error ? e.stack : undefined,
    context: { kind, stage },
  });
}

// Single endpoint: receive a multipart upload, store the image in R2 (same
// bucket as sell-order attachments, under a label-scans/ prefix), run OCR,
// persist a label_scan row, return the extraction. The camera flow on phone
// calls this once per shot.
scan.post('/label', async (c) => {
  const u = c.var.user;

  const retryAfter = rateLimited(u.id);
  if (retryAfter !== null) {
    return c.json({ error: 'Too many scans, please wait.' }, 429, { 'Retry-After': String(retryAfter) });
  }
  const sql = getDb(c.env);

  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'multipart/form-data required' }, 400);

  // workers-types models FormData.get as string|null; a file field is a File
  // at runtime. Cast to the object type so `instanceof` is valid, then keep
  // the runtime check to reject string/missing values.
  const file = form.get('file') as File | null;
  const category = (form.get('category') as string | null) as LineCategory | null;
  if (!(file instanceof File)) return c.json({ error: 'file is required' }, 400);
  if (!category || !['RAM', 'SSD', 'HDD', 'Other'].includes(category)) {
    return c.json({ error: 'category must be RAM | SSD | HDD | Other' }, 400);
  }

  // Reject unscannable / abusive uploads BEFORE touching R2 or the LLM. This
  // is a camera label flow so only images are allowed (the workspace MIME
  // allowlist may also permit PDFs for sell-order attachments — filter those
  // out here). Size cap is the workspace-configurable upload_max_bytes.
  const { maxBytes, allowedMime } = await getUploadLimits(sql);
  const imageMime = new Set([...allowedMime].filter(m => m.startsWith('image/')));
  const mime = file.type || '';
  if (!imageMime.has(mime)) {
    return c.json({ error: `unsupported image type: ${mime || 'unknown'}` }, 415);
  }
  if (file.size > maxBytes) {
    return c.json({ error: `file too large (max ${maxBytes} bytes)` }, 413);
  }

  // Upload first, then OCR. If upload fails the user retries with the same
  // shot — no orphan rows in the DB.
  const uploaded = await uploadAttachment(c.env, file, 'label-scans').catch((e) => {
    logScanFailure(c, u, 'label', 'upload', e);
    return null;
  });
  if (!uploaded) {
    return c.json({
      error: 'label image upload failed — the image store is unavailable; contact your system manager if it persists',
    }, 502);
  }

  // Without R2 configured the helper returns a usable-looking data: URL; keep
  // the frontend's placeholder filter working by normalising the stub to the
  // shape it already ignores (data:image/placeholder...).
  const deliveryUrl = uploaded.provider === 'stub'
    ? `data:image/placeholder;name=${uploaded.storageKey}`
    : uploaded.deliveryUrl;

  const bytes = await file.arrayBuffer();
  let result;
  try {
    result = await scanLabel(c.env, category, bytes);
  } catch (e) {
    logScanFailure(c, u, 'label', 'ocr', e);
    return c.json({
      error: 'label OCR failed — the AI recognition service is unavailable; contact your system manager if it persists',
    }, 502);
  }

  // Canonicalise to the catalog vocabulary before it is stored or returned —
  // otherwise near-miss values ("32 GB", "4800 MT/s", generation-in-`type`)
  // never match a UI dropdown and silently vanish from the form.
  // Then allowlist the keys: whatever extra keys the model invents must not
  // reach the DB or the prefill payload.
  result.fields = Object.fromEntries(
    Object.entries(normalizeFields(category, result.fields)).filter(([k]) =>
      EXPECTED_FIELDS_BY_CATEGORY[category].includes(k),
    ),
  );

  // Partial-fill detection. If the model skipped any expected field for this
  // category, log a warn record to errors.jsonl so an operator can grep for
  // "scan partial fill" and pull the matching image + extraction to see what
  // the OCR struggled with (e.g. speed missing on a SK Hynix SODIMM).
  // Skip the stub provider: it fills almost nothing by design, so on a deploy
  // with no AI key it would log on every scan and rotate genuine
  // 500 records out of the shared sink.
  const expected = EXPECTED_FIELDS_BY_CATEGORY[category];
  const missing = expected.filter((f) => !result.fields[f] || result.fields[f].trim() === '');
  if (missing.length > 0 && result.provider !== 'stub') {
    // The record above goes to errors.jsonl, which only exists where
    // ERROR_LOG_DIR is set — the Docker stack. On Railway stdout is the only
    // sink, so without this line the highest-volume quality signal in the
    // system is kept nowhere in production. Field *names* only: the values
    // transcribe a customer's label.
    scanLog.info('scan partial fill', {
      category,
      missing,
      missingCount: missing.length,
      expectedCount: expected.length,
      confidence: result.confidence,
      provider: result.provider,
      storageKey: uploaded.storageKey,
    });
    const dir = process.env.ERROR_LOG_DIR;
    if (dir) {
      const requestId = c.var.requestId ?? 'unknown';
      const url = new URL(c.req.url);
      void appendErrorRecord(dir, {
        ts: new Date().toISOString(),
        requestId,
        level: 'warn',
        method: c.req.method,
        path: url.pathname,
        userId: u.id,
        userEmail: u.email,
        message: `scan partial fill: ${missing.length}/${expected.length} field(s) missing (${missing.join(', ')})`,
        context: {
          category,
          missing,
          extracted: result.fields,
          confidence: result.confidence,
          provider: result.provider,
          storageKey: uploaded.storageKey,
          deliveryUrl,
        },
      });
    }
  }

  // label_scans keeps what the model read; the cross-check below is ours,
  // and the record is what shows how often the model needs it.
  await sql`
    INSERT INTO label_scans (user_id, cf_image_id, delivery_url, category, extracted, confidence, provider)
    VALUES (
      ${u.id}, ${uploaded.storageKey}, ${deliveryUrl}, ${category},
      ${sql.json(result.fields)}, ${result.confidence}, ${result.provider}
    )
  `;

  const { fields, check } = category === 'RAM'
    ? reconcileRamScan(result.fields)
    : { fields: result.fields, check: null };
  if (check && (check.partCorrected || check.conflicts.length)) {
    // Field names only, like the partial-fill line: the values transcribe a
    // customer's label.
    scanLog.info('scan part check', {
      corrected: !!check.partCorrected,
      filled: check.filled,
      conflicts: check.conflicts.map((m) => m.field),
      storageKey: uploaded.storageKey,
    });
  }

  return c.json({
    imageId: uploaded.storageKey,
    deliveryUrl,
    extracted: fields,
    confidence: result.confidence,
    provider: result.provider,
    ...(check ? { partCheck: check } : {}),
  });
});

// PayPal payment screenshot → transaction id, for the add-package form. Same
// shape as /label minus the category machinery. Nothing is persisted here:
// label_scans is category-checked, and the screenshot reference only matters
// once the package row exists — POST /api/packages carries it there. An
// abandoned scan leaves just an R2 object, like an abandoned label shot.
scan.post('/payment', async (c) => {
  const u = c.var.user;

  const retryAfter = rateLimited(u.id);
  if (retryAfter !== null) {
    return c.json({ error: 'Too many scans, please wait.' }, 429, { 'Retry-After': String(retryAfter) });
  }
  const sql = getDb(c.env);

  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'multipart/form-data required' }, 400);
  const file = form.get('file') as File | null;
  if (!(file instanceof File)) return c.json({ error: 'file is required' }, 400);

  const { maxBytes, allowedMime } = await getUploadLimits(sql);
  const imageMime = new Set([...allowedMime].filter(m => m.startsWith('image/')));
  const mime = file.type || '';
  if (!imageMime.has(mime)) {
    return c.json({ error: `unsupported image type: ${mime || 'unknown'}` }, 415);
  }
  if (file.size > maxBytes) {
    return c.json({ error: `file too large (max ${maxBytes} bytes)` }, 413);
  }

  const uploaded = await uploadAttachment(c.env, file, 'payment-screens').catch((e) => {
    logScanFailure(c, u, 'payment', 'upload', e);
    return null;
  });
  if (!uploaded) {
    return c.json({
      error: 'payment image upload failed — the image store is unavailable; contact your system manager if it persists',
    }, 502);
  }
  const deliveryUrl = uploaded.provider === 'stub'
    ? `data:image/placeholder;name=${uploaded.storageKey}`
    : uploaded.deliveryUrl;

  let result;
  try {
    result = await extractPaypalTxn(c.env, await file.arrayBuffer());
  } catch (e) {
    logScanFailure(c, u, 'payment', 'ocr', e);
    return c.json({
      error: 'payment OCR failed — the AI recognition service is unavailable; contact your system manager if it persists',
    }, 502);
  }

  return c.json({
    storageKey: uploaded.storageKey,
    deliveryUrl,
    txnId: result.txnId,
    sellerName: result.sellerName,
    confidence: result.confidence,
    provider: result.provider,
  });
});

// The serial scanner's AI mode: read the printed S/N off a label whose code
// won't decode. Nothing is stored — the shot only exists to read one string,
// and the user confirms it before it lands on the line.
scan.post('/serial', async (c) => {
  const u = c.var.user;

  const retryAfter = rateLimited(u.id);
  if (retryAfter !== null) {
    return c.json({ error: 'Too many scans, please wait.' }, 429, { 'Retry-After': String(retryAfter) });
  }
  const sql = getDb(c.env);

  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'multipart/form-data required' }, 400);
  const file = form.get('file') as File | null;
  if (!(file instanceof File)) return c.json({ error: 'file is required' }, 400);

  const { maxBytes, allowedMime } = await getUploadLimits(sql);
  const imageMime = new Set([...allowedMime].filter(m => m.startsWith('image/')));
  const mime = file.type || '';
  if (!imageMime.has(mime)) {
    return c.json({ error: `unsupported image type: ${mime || 'unknown'}` }, 415);
  }
  if (file.size > maxBytes) {
    return c.json({ error: `file too large (max ${maxBytes} bytes)` }, 413);
  }

  try {
    const result = await extractSerial(c.env, await file.arrayBuffer());
    return c.json({ serial: result.serial, provider: result.provider });
  } catch (e) {
    logScanFailure(c, u, 'serial', 'ocr', e);
    return c.json({
      error: 'serial OCR failed — the AI recognition service is unavailable; contact your system manager if it persists',
    }, 502);
  }
});

export default scan;
