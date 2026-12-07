import Anthropic from '@anthropic-ai/sdk';
import { log } from '../../lib/log';
import {
  EmptyAnswerError, IncompleteTurnError, RefusalError, toBase64, type AiModel, type AiUsage, type LlmProvider,
} from './types';

const alog = log.child({ module: 'ai' });

// USD per million tokens (input, output). Anthropic's API reports tokens, not
// dollars, and the PO review's per-PO cost cap needs dollars. A model not
// listed is charged at the dearest rate, so a new one can't slip past the cap.
const PRICES: Record<string, [number, number]> = {
  'claude-fable-5-2': [8, 40],
  'claude-mythos-5-2': [8, 40],
  'claude-fable-5-1': [10, 50],
  'claude-mythos-5-1': [10, 50],
  'claude-fable-5': [10, 50],
  'claude-mythos-5': [10, 50],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-opus-4-8': [5, 25],
  'claude-opus-4-7': [5, 25],
  'claude-opus-4-6': [5, 25],
  'claude-opus-4-5': [5, 25],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-sonnet-4-6': [3, 15],
  'claude-sonnet-4-5': [3, 15],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-haiku-4-5': [1, 5],
};
const UNKNOWN_PRICE: [number, number] = [10, 50];
// Haiku 5.5 alone is priced by prompt length.
const HAIKU_55_LONG_OVER = 100_000;
const HAIKU_55_LONG: [number, number] = [0.5, 2.5];
// A backstop only: every leg of a paused turn shares the caller's deadline.
const MAX_LEGS = 6;
const WEB_SEARCH_USD = 0.01;
const LIST_TIMEOUT_MS = 10_000;
const CAPS_TIMEOUT_MS = 5_000;

/** The Models API lists snapshots by dated id (claude-haiku-4-5-20251001). */
export function anthropicPrice(model: string): [number, number] | undefined {
  return PRICES[model] ?? PRICES[model.replace(/-\d{8}$/, '')];
}

/** What one request costs per million tokens, given its prompt size. */
function requestPrice(model: string, promptTokens: number): [number, number] {
  if (/^claude-haiku-5-5/.test(model) && promptTokens > HAIKU_55_LONG_OVER) return HAIKU_55_LONG;
  return anthropicPrice(model) ?? UNKNOWN_PRICE;
}

/** What a request may ask of a model; older ones refuse effort and dynamic filtering. */
export type ClaudeCaps = { effort: boolean; dynamicWebSearch: boolean };

// Assumed when the Models API can't be asked: both features left out, which
// every current model accepts.
const SAFE_CAPS: ClaudeCaps = { effort: false, dynamicWebSearch: false };

const capsCache = new Map<string, ClaudeCaps>();

export function _resetCapsForTests(): void {
  capsCache.clear();
}

function capsOf(m: Anthropic.ModelInfo): ClaudeCaps {
  // The API promises every key; a model that lacks one is read as lacking the
  // feature rather than failing the call.
  const c = m.capabilities as Partial<Anthropic.ModelCapabilities> | null;
  return {
    effort: !!c?.effort?.supported && !!c.effort.low?.supported,
    // web_search_20260209 runs the search from code execution by default, which
    // models without programmatic tool calling (Haiku 4.5) answer with a 400.
    dynamicWebSearch: !!c?.code_execution?.supported,
  };
}

function client(apiKey: string | undefined): Anthropic {
  return new Anthropic({
    apiKey,
    // Retries and the deadline belong to ai/llm.ts, which runs them the same
    // way for every provider.
    maxRetries: 0,
    // Resolved per call so a test's stubbed fetch is the one used.
    fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
  });
}

async function modelCaps(apiKey: string, model: string, signal: AbortSignal): Promise<ClaudeCaps> {
  const hit = capsCache.get(model);
  if (hit) return hit;
  try {
    const caps = capsOf(await client(apiKey).models.retrieve(model, {}, { signal, timeout: CAPS_TIMEOUT_MS }));
    capsCache.set(model, caps);
    return caps;
  } catch (e) {
    if (signal.aborted) throw signal.reason;
    // Not cached: the next call asks again.
    return SAFE_CAPS;
  }
}

function toParams(turns: Parameters<LlmProvider['complete']>[1]['turns']): Anthropic.MessageParam[] {
  return turns.map((t) => {
    if (t.role === 'assistant') return { role: 'assistant', content: t.text };
    return {
      role: 'user',
      content: [
        // Images first: Claude reads an image better when it comes before the ask.
        ...(t.images ?? []).map((img): Anthropic.ImageBlockParam => {
          const { mime, data } = toBase64(img);
          return { type: 'image', source: { type: 'base64', media_type: mime, data } };
        }),
        { type: 'text', text: t.text },
      ],
    };
  });
}

/** URLs of the web search results and citations in a reply, in order. */
function sourcesOf(content: readonly Anthropic.ContentBlock[]): string[] {
  const out: string[] = [];
  for (const b of content) {
    if (b.type === 'text') {
      for (const c of b.citations ?? []) {
        if ('url' in c && typeof c.url === 'string') out.push(c.url);
      }
    } else if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
      for (const r of b.content) {
        if (typeof r.url === 'string') out.push(r.url);
      }
    }
  }
  return out;
}

export const anthropicProvider: LlmProvider = {
  id: 'anthropic',

  async complete(apiKey, req) {
    const messages = toParams(req.turns);
    const usage: AiUsage = { promptTokens: 0, completionTokens: 0, costUsd: 0 };
    const caps = await modelCaps(apiKey, req.model, req.signal);
    const webSearch: Anthropic.ToolUnion = caps.dynamicWebSearch
      ? { type: 'web_search_20260209', name: 'web_search', max_uses: 3 }
      : { type: 'web_search_20250305', name: 'web_search', max_uses: 3 };
    let text = '';
    // The pages it read and cited: the text alone drops them, and a JSON
    // re-ask needs them to list its sources.
    const sources = new Set<string>();
    let container: string | undefined;
    let paused = false;
    // A web-search turn can pause mid-way (`pause_turn`); sending its content
    // back lets the model carry on from where it stopped.
    for (let leg = 0; leg < MAX_LEGS; leg++) {
      let msg: Anthropic.Message;
      try {
        msg = await client(apiKey).messages.create(
          {
            model: req.model,
            max_tokens: req.maxTokens,
            // These are transcription and lookup jobs: low effort keeps them
            // quick and cheap, and current models refuse `temperature`.
            ...(caps.effort ? { output_config: { effort: 'low' as const } } : {}),
            messages,
            ...(req.webSearch ? { tools: [webSearch] } : {}),
            // A paused dynamic-filtering search resumes in the container it ran in.
            ...(container ? { container } : {}),
          },
          { signal: req.signal },
        );
      } catch (e) {
        // A leg after the first fails with earlier legs, and their searches,
        // already billed: report that spend, and don't let a fresh ask pay
        // for the same searches again.
        if (leg > 0) {
          const why = req.signal.aborted ? 'timed out mid-search'
            : e instanceof Anthropic.APIError ? `${e.status ?? ''} mid-search: ${e.message}`
            : `failed mid-search: ${e instanceof Error ? e.message : String(e)}`;
          throw new IncompleteTurnError('Anthropic', why, usage);
        }
        // Surface our own deadline as the timeout ai/llm.ts retries on.
        if (req.signal.aborted) throw req.signal.reason;
        if (e instanceof Anthropic.APIError) throw new Error(`Anthropic ${e.status ?? ''}: ${e.message}`);
        throw e;
      }
      const [inPerM, outPerM] = requestPrice(req.model, msg.usage.input_tokens);
      usage.promptTokens += msg.usage.input_tokens;
      usage.completionTokens += msg.usage.output_tokens;
      usage.costUsd += (msg.usage.input_tokens * inPerM + msg.usage.output_tokens * outPerM) / 1e6
        + (msg.usage.server_tool_use?.web_search_requests ?? 0) * WEB_SEARCH_USD;
      if (msg.stop_reason === 'refusal') throw new RefusalError('Anthropic', usage);
      text += msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      for (const url of sourcesOf(msg.content)) sources.add(url);
      paused = msg.stop_reason === 'pause_turn';
      if (!paused) break;
      container = msg.container?.id ?? container;
      messages.push({ role: 'assistant', content: msg.content });
    }
    // Still searching when the legs ran out: what it wrote so far is a
    // preamble, and a fresh ask would pay for the same searches again.
    if (paused) throw new IncompleteTurnError('Anthropic', 'the web search did not finish', usage);
    if (!text.trim()) throw new EmptyAnswerError('Anthropic', usage);
    return { text, usage, sources: [...sources] };
  },

  async listModels(apiKey) {
    const out: AiModel[] = [];
    const unpriced: string[] = [];
    for await (const m of client(apiKey).models.list({ limit: 100 }, { timeout: LIST_TIMEOUT_MS })) {
      if (m.lifecycle === 'retired') continue;
      capsCache.set(m.id, capsOf(m));
      const price = anthropicPrice(m.id);
      if (!price) unpriced.push(m.id);
      const caps = m.capabilities as Partial<Anthropic.ModelCapabilities> | null;
      out.push({
        id: `anthropic:${m.id}`,
        provider: 'anthropic',
        name: m.display_name,
        contextLength: m.max_input_tokens,
        promptPerM: price?.[0] ?? null,
        completionPerM: price?.[1] ?? null,
        structuredOutputs: caps?.structured_outputs?.supported ?? true,
        inputModalities: caps?.image_input?.supported === false ? ['text'] : ['text', 'image'],
        outputModalities: ['text'],
      });
    }
    // Said here, where the list is read, so a new model shows up in the log
    // the day Anthropic lists it rather than as a surprising cost-cap stop.
    if (unpriced.length > 0) {
      alog.warn('Anthropic lists models with no price here; the cost cap charges them the top rate', { models: unpriced });
    }
    return out;
  },
};
