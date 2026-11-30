import type {CompletionRequest, CompletionResult, FatalKind} from './index.ts';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

/**
 * 401 is a key OpenRouter does not know and 402 an empty balance. 403 is left
 * out on purpose: it is moderation of this one post's text.
 */
function fatalFor(status: number): FatalKind | undefined {
  if (status === 401) return 'auth';
  if (status === 402) return 'billing';
  return undefined;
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
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    const fatal = fatalFor(response.status);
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
