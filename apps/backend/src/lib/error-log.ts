// Append-only JSONL sink for unhandled errors, separate from the Docker
// container's stdout stream. Each record is one JSON object per line so the
// file is greppable and tail-friendly. When errors.jsonl crosses maxBytes it's
// renamed errors-YYYYMMDD-HHMMSS.jsonl and a fresh file starts; the oldest
// rotated files past maxFiles are pruned. All writes go through a single
// promise chain so concurrent calls can't interleave bytes within a line.

import { promises as fs } from 'node:fs';
import { join } from 'node:path';

import { log, releaseCommit, releaseVersion } from './log';

export interface ErrorRecord {
  ts: string;
  requestId: string;
  // Stamped by appendErrorRecord from the running build — callers never set
  // these. Weeks of 500s in one file are only diagnosable if each line says
  // which release produced it.
  version?: string;
  commit?: string;
  // 'error' for unhandled 500s (default); 'warn' for non-fatal events worth
  // grepping later (e.g. scans where the AI didn't fill the form).
  level?: 'error' | 'warn';
  method?: string;
  path?: string;
  query?: string;
  userId?: number | string;
  userEmail?: string;
  message: string;
  stack?: string;
  // Optional structured context. Kept opaque so callers can attach domain
  // payload without bloating the interface (scan results, validation diffs).
  context?: Record<string, unknown>;
}

// Public routes carry a bearer-equivalent secret in the URL path: the retired
// vendor portal's token (/api/public/vendor/<token>/…), still redacted because
// old links outlive the route; the Shippo webhook's secret (/api/public/shippo/<secret>),
// which is the whole credential — Shippo publishes no signature to verify
// against; the seller-fill link (/api/public/shipping/<token>), whose own
// header says outright that the token in the URL *is* the credential; and the
// buyer catalog's one shareable link (/api/public/catalog/<token>/…), which
// only rotating takes back. None may reach the durable log, where it would be
// replayable.
//
// Not anchored: this also runs over preformatted request lines, where the path
// sits mid-string. Lives here rather than beside app.onError because every
// writer into this sink needs it, not just the unhandled-500 path.
const PUBLIC_SECRET_PREFIX = String.raw`(\/api\/public\/(?:vendor|shippo|shipping|catalog)\/)`;
const PUBLIC_SECRET_PATH_RE = new RegExp(String.raw`${PUBLIC_SECRET_PREFIX}[^/\s?]+`);

export function redactSensitivePath(pathname: string): string {
  return pathname.replace(PUBLIC_SECRET_PATH_RE, '$1<redacted>');
}

const SENSITIVE_QUERY_KEYS = new Set([
  'token', 'code', 'access_token', 'refresh_token', 'client_secret', 'at', 'rt',
]);

// The same job for a whole browser URL, which is what a client error report
// carries. Deliberately regexes over the raw string rather than parsing it:
//
//   - `new URL()` throws on a RELATIVE href, and this value is browser-supplied,
//     so a parse-then-recompose design leaks exactly the case it must not — a
//     posted "/v/<token>" would fall through unredacted.
//   - The SPA is hash-routed, so the interesting part of an authenticated href
//     is the fragment. Recomposing origin+pathname+search drops it and collapses
//     every report to "https://host/", destroying the field's whole point.
//
// Redacts the portal tokens a browser may still carry in the SPA path (/v/<t>
// from the retired vendor portal, /s/<t>, the buyer catalog's /shop/<t>) as
// well as the API routes above, and sweeps
// sensitive query keys anywhere in the string, including inside the fragment.
// Stops at `#` too, unlike the path form: an href carries a fragment.
const PUBLIC_SECRET_HREF_RE = new RegExp(String.raw`${PUBLIC_SECRET_PREFIX}[^/?#\s]+`, 'g');
const PORTAL_PATH_RE = /(\/(?:[vs]|shop)\/)[^/?#\s]+/g;
const SENSITIVE_QUERY_RE = new RegExp(
  `([?&#](?:${[...SENSITIVE_QUERY_KEYS].join('|')})=)[^&#\\s]*`,
  'gi',
);

export function redactSensitiveHref(raw: string): string {
  return raw
    .replace(PUBLIC_SECRET_HREF_RE, '$1<redacted>')
    .replace(PORTAL_PATH_RE, '$1<redacted>')
    .replace(SENSITIVE_QUERY_RE, '$1<redacted>');
}

export function redactSensitiveQuery(search: string): string | undefined {
  if (!search) return undefined;
  const params = new URLSearchParams(search);
  let changed = false;
  for (const k of [...params.keys()]) {
    if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase())) { params.set(k, '<redacted>'); changed = true; }
  }
  return changed ? `?${params.toString()}` : search;
}

export interface AppendOptions {
  maxBytes?: number;
  maxFiles?: number;
}

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_FILES = 10;
const LIVE_FILE = 'errors.jsonl';

let chain: Promise<unknown> = Promise.resolve();

export function _resetForTests(): void {
  chain = Promise.resolve();
}

export function appendErrorRecord(
  dir: string,
  record: ErrorRecord,
  options: AppendOptions = {},
): Promise<void> {
  const stamped: ErrorRecord = {
    ...record,
    version: record.version ?? releaseVersion(),
    commit: record.commit ?? releaseCommit(),
  };
  const next = chain.then(() => writeOne(dir, stamped, options)).catch((err) => {
    // Last-resort surface: the sink must never throw out of app.onError.
    log.error('error-log sink failed', err);
  });
  chain = next;
  return next;
}

async function writeOne(dir: string, record: ErrorRecord, options: AppendOptions): Promise<void> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;

  await fs.mkdir(dir, { recursive: true });
  const livePath = join(dir, LIVE_FILE);
  const line = JSON.stringify(record) + '\n';

  const size = await fileSize(livePath);
  // Rotate when the file has reached the cap. Overshoot is bounded by the
  // line that triggered the threshold — that line lives in the rotated file
  // and the live file restarts empty on the next call.
  if (size >= maxBytes) {
    await rotate(dir, livePath, maxFiles);
  }

  await fs.appendFile(livePath, line, 'utf8');
}

async function fileSize(path: string): Promise<number> {
  try {
    const st = await fs.stat(path);
    return st.size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw err;
  }
}

// Seconds alone collided: two rotations in one second renamed onto the same
// archive, and the first one's records were gone despite the retention count.
// A per-process sequence makes names unique within a run; the existence check
// covers a restart, which resets it.
let rotateSeq = 0;

async function rotate(dir: string, livePath: string, maxFiles: number): Promise<void> {
  const stamp = timestamp();
  let target: string;
  do {
    target = join(dir, `errors-${stamp}-${String(++rotateSeq).padStart(3, '0')}.jsonl`);
  } while (await fileSize(target) > 0);
  await fs.rename(livePath, target);
  await pruneOldest(dir, maxFiles);
}

async function pruneOldest(dir: string, maxFiles: number): Promise<void> {
  const entries = await fs.readdir(dir);
  const rotated = entries.filter((f) => /^errors-\d{8}-\d{6}(?:-\d+)?\.jsonl$/.test(f));
  if (rotated.length <= maxFiles) return;

  const withMtime = await Promise.all(
    rotated.map(async (name) => {
      const path = join(dir, name);
      const st = await fs.stat(path);
      return { path, mtime: st.mtimeMs };
    }),
  );
  withMtime.sort((a, b) => a.mtime - b.mtime);
  const toDelete = withMtime.slice(0, withMtime.length - maxFiles);
  await Promise.all(toDelete.map((e) =>
    fs.unlink(e.path).catch((err) => log.warn('error-log prune failed', err))));
}

function timestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    d.getUTCFullYear().toString() +
    pad(d.getUTCMonth() + 1) +
    pad(d.getUTCDate()) +
    '-' +
    pad(d.getUTCHours()) +
    pad(d.getUTCMinutes()) +
    pad(d.getUTCSeconds())
  );
}
