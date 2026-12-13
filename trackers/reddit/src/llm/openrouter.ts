import type {CompletionRequest, CompletionResult, FatalKind} from './index.ts';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

/**
 * 401 is a key OpenRouter does not know and 402 an empty balance. A 403 is
 * either moderation of this one post's text, which stays that post's own
 * failure, or a spent key limit, workspace budget or guardrail budget. The
 * budget refusals name their limit in `error.metadata.limit_source`
 * (`openrouter_key_limit`, `workspace_budget`, `guardrail_budget`) and fail
 * every post alike, so they are billing. Not every one carries the field, so
 * a 403 whose message speaks of a limit or budget is billing too, unless it
 * carries moderation's `reasons` or `flagged_input`.
 */
function fatalFor(status: number, body: string): FatalKind | undefined {
  if (status === 401) return 'auth';
  if (status === 402) return 'billing';
  if (status === 403 && isBudgetRefusal(body)) return 'billing';
  return undefined;
}

const BUDGET_WORDS = /\b(?:limit|budget|credits?)\b/i;

function isBudgetRefusal(body: string): boolean {
  let error: {message?: unknown; metadata?: Record<string, unknown>} | undefined;
  try {
    error = (JSON.parse(body) as {error?: typeof error}).error;
  } catch {
    return false;
  }
  const meta = error?.metadata ?? {};
  const source = meta['limit_source'];
  if (typeof source === 'string' && source !== '') return true;
  if ('reasons' in meta || 'flagged_input' in meta) return false;
  return typeof error?.message === 'string' && BUDGET_WORDS.test(error.message);
}

export async function completeOpenRouter(req: CompletionRequest): Promise<CompletionResult> {
  let response: Response;
  try {
    response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${req.apiKey}`,
        'Content-Type': 'application/json',
        // OpenRouter attributes traffic with these; they are not auth.
        'HTTP-Referer': 'https://recycleservers.com',
        'X-Title': 'Recycle Servers Reddit Tracker',
      },
      body: JSON.stringify({
        model: req.model,
        temperature: 0,
        max_tokens: req.maxTokens,
        messages: [
          {role: 'system', content: req.systemPrompt},
          {role: 'user', content: req.userMessage},
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {name: req.schemaName, strict: true, schema: req.schema},
        },
      }),
      signal: req.signal,
    });
  } catch (e) {
    return {kind: 'error', message: e instanceof Error ? e.message : String(e)};
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const detail = body.slice(0, 300);
    const fatal = fatalFor(response.status, body);
    return {
      kind: 'error',
      message: `OpenRouter HTTP ${response.status}: ${detail}`,
      ...(fatal ? {fatal} : {}),
    };
  }

  let payload: {
    choices?: Array<{message?: {content?: string}; finish_reason?: string}>;
    error?: {message?: string};
  };
  try {
    payload = await response.json() as typeof payload;
  } catch (e) {
    return {kind: 'error', message: `unparseable OpenRouter response: ${String(e)}`};
  }

  // OpenRouter can return HTTP 200 with an error object when an upstream
  // provider fails mid-stream.
  if (payload.error) {
    return {kind: 'error', message: `OpenRouter error: ${payload.error.message ?? 'unknown'}`};
  }

  if (payload.choices?.[0]?.finish_reason === 'length') {
    return {
      kind: 'error',
      message: `OpenRouter hit max_tokens (${req.maxTokens}) before finishing the verdict; `
        + 'raise it on the ERP\'s Reddit page (Workflow ▸ Evaluate)',
    };
  }

  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') {
    return {kind: 'error', message: 'OpenRouter returned no message content'};
  }
  return {kind: 'ok', content};
}
