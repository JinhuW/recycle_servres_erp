// Prometheus metrics for the Hono backend, scraped by the homelab Prometheus.
//
// One process-wide Registry. Default Node.js metrics (heap, GC, eventloop
// lag) plus HTTP and page-load histograms and a few counters. Route labels
// come from Hono's matched-pattern (`c.req.routePath`), NOT the raw URL —
// otherwise every order ID would mint a fresh series and blow up
// cardinality on the remote Prometheus.
//
// This is the only performance record the ERP keeps. Counters restart with
// each deploy, which rate() absorbs; the `release` label on every series is
// what lets two releases be compared.

import type { Context, Next } from 'hono';
import { Registry, collectDefaultMetrics, Counter, Histogram } from 'prom-client';
import { releaseVersion } from './lib/log';
import { secretMatches } from './lib/secret';
import type { Env } from './types';

const registry = new Registry();
registry.setDefaultLabels({ release: releaseVersion() });
collectDefaultMetrics({ register: registry });

const BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

const httpRequestDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds, labeled by Hono matched route.',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: BUCKETS_SECONDS,
  registers: [registry],
});

const httpRequestsTotal = new Counter({
  name: 'http_requests_total',
  help: 'HTTP requests served, labeled by Hono matched route.',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [registry],
});

// What the browser waited for, one observation per real page load. shell and
// page are closed sets (routes/clientTimings.ts), so a URL can't become a label.
const pageLoadLabels = ['shell', 'page'] as const;
const pageLoadSeconds = {
  load: new Histogram({
    name: 'web_page_load_seconds',
    help: 'Browser load event time per full page load.',
    labelNames: pageLoadLabels, buckets: BUCKETS_SECONDS, registers: [registry],
  }),
  lcp: new Histogram({
    name: 'web_page_lcp_seconds',
    help: 'Largest Contentful Paint per full page load.',
    labelNames: pageLoadLabels, buckets: BUCKETS_SECONDS, registers: [registry],
  }),
  ttfb: new Histogram({
    name: 'web_page_ttfb_seconds',
    help: 'Time to first byte of the document per full page load.',
    labelNames: pageLoadLabels, buckets: BUCKETS_SECONDS, registers: [registry],
  }),
};

export function observePageLoad(
  metric: keyof typeof pageLoadSeconds, shell: string, page: string, ms: number,
): void {
  pageLoadSeconds[metric].observe({ shell, page }, ms / 1000);
}

export const ocrCallsTotal = new Counter({
  name: 'ocr_calls_total',
  help: 'OCR scan attempts. outcome ∈ {ok, error, stub}.',
  labelNames: ['provider', 'outcome'] as const,
  registers: [registry],
});

export const oauthGrantsTotal = new Counter({
  name: 'oauth_grants_total',
  help: 'OAuth 2.1 access-token mints by grant_type and outcome.',
  labelNames: ['grant_type', 'status'] as const,
  registers: [registry],
});

export const oauthRefreshRevocationsTotal = new Counter({
  name: 'oauth_refresh_revocations_total',
  help: 'Refresh-token family revocations by reason.',
  labelNames: ['reason'] as const,
  registers: [registry],
});

export const mcpToolCallsTotal = new Counter({
  name: 'mcp_tool_calls_total',
  help: 'MCP tools/call invocations by tool name and outcome.',
  labelNames: ['tool', 'status'] as const,
  registers: [registry],
});

export const marketWritesTotal = new Counter({
  name: 'market_writes_total',
  help: 'Per-row outcomes from POST /api/market/values.',
  labelNames: ['outcome'] as const,
  registers: [registry],
});

export const accessGateRefusalsTotal = new Counter({
  name: 'access_gate_refusals_total',
  help: 'Signed-in calls the access gate refused (enforce) or would have (log).',
  labelNames: ['mode'] as const,
  registers: [registry],
});

// Hono middleware: times every request and records the result.
// Must run after request-id/CORS but before route handlers so the matched
// route pattern is available when next() returns.
export async function metricsMiddleware(c: Context, next: Next): Promise<void> {
  const start = process.hrtime.bigint();
  try {
    await next();
  } finally {
    const elapsedNs = Number(process.hrtime.bigint() - start);
    const seconds = elapsedNs / 1e9;
    // c.req.routePath is the matched Hono pattern (e.g. "/api/orders/:id").
    // For requests that match only a catch-all middleware (e.g. true 404s)
    // it returns "*"; defended with || 'unmatched' in case Hono ever changes
    // that contract. Either way the label cardinality stays bounded.
    const route = c.req.routePath || 'unmatched';
    const status = String(c.res.status);
    const labels = { method: c.req.method, route, status };
    httpRequestDuration.observe(labels, seconds);
    httpRequestsTotal.inc(labels);
  }
}

// /metrics handler: serializes the registry in Prometheus exposition format.
// The Worker forwards /metrics, so in production it is reachable from the
// internet and the bearer is the only thing between it and anyone. Route
// names and traffic are not for strangers, so production without a token
// serves nothing rather than everything.
export async function metricsHandler(c: Context): Promise<Response> {
  const env = c.env as Env;
  if (env.METRICS_TOKEN) {
    const bearer = c.req.header('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!secretMatches(bearer, env.METRICS_TOKEN)) {
      return c.json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
    }
  } else if (env.NODE_ENV === 'production') {
    return c.json({ error: 'not found' }, 404);
  }
  const body = await registry.metrics();
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': registry.contentType },
  });
}
