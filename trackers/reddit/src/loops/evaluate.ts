// Stage 2: decide which discovered posts are worth buying.
//
// Runs independently of polling so a slow or failing LLM never stalls post
// discovery, and vice versa.
//
// When a candidate prompt is on trial, each post is judged a second time by
// it. The candidate never changes a post's status — only the live verdict
// does — so a candidate can reach the dev chat but never the buyers.

import {createHash} from 'node:crypto';
import type {AlertSender} from '../alerts.ts';
import {claimPosts, deferPost, recordEvaluation, rejectPost, releasePostFailure} from '../claims.ts';
import type {Sql} from '../db.ts';
import {
  evaluatePost,
  parseModelRef,
  type Evaluation,
  type FatalKind,
  type LlmKeys,
  type Provider,
} from '../llm/index.ts';
import type {KeySource} from '../llm/keys.ts';
import type {Logger} from '../logger.ts';
import {
  candidateConfig,
  ensurePromptVersion,
  liveConfig,
  recordCandidateVerdict,
} from '../prompts.ts';
import {sendReview} from '../review.ts';
import {listRules} from '../rules.ts';
import type {SettingsStore} from '../settings.ts';

/** Small batch: each item is a paid API call, and claims should turn over fast. */
export const EVALUATE_BATCH_SIZE = 3;

export interface EvaluateDeps {
  sql: Sql;
  workerId: string;
  /** Read once per batch, so a key the ERP pushes lands within the store's TTL. */
  keys: KeySource;
  settings: SettingsStore;
  /** Sends the dev-chat review of a post only the candidate flagged. */
  alerts: AlertSender;
  logger: Logger;
}

/** How often a missing provider key is reported while posts wait on it. */
export const NO_KEY_WARN_INTERVAL_MS = 15 * 60_000;

/** When each missing-key warning last went out, by setting and model. */
const noKeyWarnedAt = new Map<string, number>();

/** Forgets the warning throttle, so tests start from a clean slate. */
export function resetNoKeyWarnings(): void {
  noKeyWarnedAt.clear();
}

function hasKey(keys: LlmKeys, model: string): boolean {
  return Boolean(keys[parseModelRef(model).provider]);
}

/**
 * Warns about a model whose provider has no key, at most once per interval:
 * every warn reaches the ops group, and the loop checks every few seconds.
 */
function warnNoKey(logger: Logger, setting: string, model: string, now = Date.now()): void {
  const throttleKey = `${setting}:${model}`;
  if (now - (noKeyWarnedAt.get(throttleKey) ?? -Infinity) < NO_KEY_WARN_INTERVAL_MS) return;
  noKeyWarnedAt.set(throttleKey, now);
  const {provider} = parseModelRef(model);
  logger.warn(`no API key for ${setting}'s provider`, {
    setting,
    model,
    provider,
    fix: `paste a ${provider} key on the ERP's Settings ▸ AI models`,
  });
}

/** How long the loop claims nothing after a provider refused the key or the balance. */
export const PROVIDER_BLOCK_MS = 5 * 60_000;
/** Shorter than the block: a new key voids the block, and these posts should not wait it out. */
const FATAL_DEFER_SECONDS = 60;

interface ProviderBlock {
  until: number;
  /** Which key was refused, so a different one is tried at once. Never the key. */
  keyId: string;
}

/**
 * Keyed by `provider:<p>` when the live model was refused, and by
 * `candidate:<ref>` when a candidate was: a candidate's 402 can be its own (a
 * dearer model, a request too large for the credit left), and blocking its
 * whole provider would stop the live verdicts buyers wait on. Only the trial
 * reads a candidate block, so one on the live model's own ref doesn't stop
 * live judging either.
 */
const providerBlocks = new Map<string, ProviderBlock>();
/** When each refusal was last reported, by provider and class. */
const fatalReportedAt = new Map<string, number>();

/** Forgets blocks and their throttle, so tests start from a clean slate. */
export function resetProviderBlocks(): void {
  providerBlocks.clear();
  fatalReportedAt.clear();
}

function keyId(key: string | undefined): string {
  return createHash('sha256').update(key ?? '').digest('hex').slice(0, 12);
}

type BlockScope = 'provider' | 'candidate';

function blockKey(scope: BlockScope, model: string): string {
  const {provider, model: id} = parseModelRef(model);
  return scope === 'provider' ? `provider:${provider}` : `candidate:${provider}:${id}`;
}

function blockHolds(key: string, provider: Provider, keys: LlmKeys, now: number): boolean {
  const block = providerBlocks.get(key);
  if (!block) return false;
  if (now >= block.until || block.keyId !== keyId(keys[provider])) {
    providerBlocks.delete(key);
    return false;
  }
  return true;
}

/** True while `model`'s provider, or for a trial the model itself, is blocked for the key now stored. */
function isBlocked(keys: LlmKeys, model: string, scope: BlockScope, now = Date.now()): boolean {
  const {provider} = parseModelRef(model);
  // Both are checked so a lapsed or voided entry is cleared either way.
  const byProvider = blockHolds(blockKey('provider', model), provider, keys, now);
  const byModel = scope === 'candidate' && blockHolds(blockKey('candidate', model), provider, keys, now);
  return byProvider || byModel;
}

/**
 * Blocks the provider (or only the trial's model, for `scope` 'candidate') and reports the
 * refusal, at most once per interval: an error line reaches the ops group, and
 * the loop comes back every few seconds.
 */
function noteFatal(
  logger: Logger,
  keys: LlmKeys,
  setting: string,
  model: string,
  fatal: FatalKind,
  error: string,
  scope: BlockScope,
  now = Date.now(),
): void {
  const {provider} = parseModelRef(model);
  providerBlocks.set(blockKey(scope, model), {until: now + PROVIDER_BLOCK_MS, keyId: keyId(keys[provider])});
  const throttleKey = `${setting}:${provider}:${fatal}`;
  if (now - (fatalReportedAt.get(throttleKey) ?? -Infinity) < NO_KEY_WARN_INTERVAL_MS) return;
  fatalReportedAt.set(throttleKey, now);
  logger.error(fatal === 'auth' ? 'provider key refused' : 'provider account out of credit', {
    setting,
    model,
    provider,
    error,
    fix: fatal === 'auth'
      ? `paste a working ${provider} key on the ERP's Settings ▸ AI models`
      : `add credit to the ${provider} account, or pick another provider's model on the ERP's Reddit page`,
  });
}

export async function evaluateOnce(deps: EvaluateDeps): Promise<boolean> {
  const {sql, workerId, logger} = deps;

  // Keys are checked before claiming: a post judged without one would count
  // an attempt per batch and be parked 'failed' within minutes, losing the lead.
  const settings = await deps.settings.get();
  const keys = await deps.keys.get();
  if (!hasKey(keys, settings.llmModel)) {
    const [waiting] = await sql<Array<{exists: boolean}>>`
      SELECT EXISTS (SELECT 1 FROM posts WHERE status = 'new') AS exists`;
    if (waiting?.exists) warnNoKey(logger, 'llm_model', settings.llmModel);
    return false;
  }
  // A refused key or an empty balance fails every post the same way. Claiming
  // nothing until the block lapses is what keeps their attempts at zero.
  if (isBlocked(keys, settings.llmModel, 'provider')) return false;

  const posts = await claimPosts(sql, workerId, 'new', EVALUATE_BATCH_SIZE);
  if (posts.length === 0) return false;

  const cutoff = Date.now() - settings.maxPostAgeHours * 3600_000;
  // One cheap SELECT per batch keeps rule edits reaching the fleet as fast as
  // a settings change, without another cache to invalidate.
  const enabledRules = (await listRules(sql)).filter((r) => r.enabled);
  const live = liveConfig(settings, enabledRules);
  const liveVersionId = await ensurePromptVersion(sql, live);
  let candidate = candidateConfig(settings);
  if (candidate && !hasKey(keys, candidate.model)) {
    // A trial without a key would only log a failure per post.
    warnNoKey(logger, 'candidate_llm_model', candidate.model);
    candidate = null;
  }
  if (candidate && isBlocked(keys, candidate.model, 'candidate')) candidate = null;
  const candidateVersionId = candidate ? await ensurePromptVersion(sql, candidate) : null;

  for (const [i, post] of posts.entries()) {
    // Every outcome ends in exactly one post_evaluated event carrying the
    // post itself and the filter's verdict, so the prompt's behaviour can be
    // audited from OpenSearch alone (event: post_evaluated, verdict: …).
    const postFields = {
      redditId: post.reddit_id,
      subreddit: post.subreddit,
      title: post.title,
      // Enough body to judge the verdict without shipping 8k-char posts.
      selftext: post.selftext.slice(0, 500),
      author: post.author,
      url: post.url,
      postedAt: post.posted_at.toISOString(),
      model: live.model,
      promptVersionId: liveVersionId,
    };

    // Re-check age here as well as at insert: a post can go stale while it
    // waits behind a backlog, and a stale listing is not worth paying for.
    if (post.posted_at.getTime() < cutoff) {
      await rejectPost(sql, workerId, post.reddit_id, 'too_old');
      logger.event('post_evaluated', {...postFields, verdict: 'rejected', rejectReason: 'too_old'});
      continue;
    }

    const input = {
      subreddit: post.subreddit,
      title: post.title,
      selftext: post.selftext,
      author: post.author,
    };
    const result = await evaluatePost(input, {keys, maxTokens: settings.llmMaxTokens, ...live});

    if (result.kind === 'error' && result.fatal) {
      noteFatal(logger, keys, 'llm_model', live.model, result.fatal, result.message, 'provider');
      // This post and the unjudged rest of the batch go back without an
      // attempt counted: the fault is the account's, not theirs.
      for (const waiting of posts.slice(i)) {
        await deferPost(sql, workerId, waiting.reddit_id, FATAL_DEFER_SECONDS);
      }
      logger.event('post_evaluated', {
        ...postFields,
        verdict: 'deferred',
        error: result.message,
        fatal: result.fatal,
      });
      return false;
    }

    if (result.kind === 'error') {
      // The candidate waits for the retry too, so both verdicts on a post
      // always come from the same attempt.
      await releasePostFailure(sql, workerId, post.reddit_id);
      logger.warn('evaluation failed', {redditId: post.reddit_id, error: result.message});
      logger.event('post_evaluated', {
        ...postFields,
        verdict: 'error',
        error: result.message,
        attempt: post.attempts + 1,
      });
      continue;
    }

    let candidateVerdict: Evaluation | null = null;
    if (candidate && candidateVersionId !== null) {
      const trial = await evaluatePost(input, {keys, maxTokens: settings.llmMaxTokens, ...candidate});
      if (trial.kind === 'ok') {
        candidateVerdict = trial.evaluation;
        await recordCandidateVerdict(sql, post.reddit_id, candidateVersionId, candidateVerdict);
      } else if (trial.fatal) {
        // The trial stands down for the block; the live verdict goes on, even
        // on the same provider, so only the candidate's model is blocked.
        noteFatal(
          logger, keys, 'candidate_llm_model', candidate.model, trial.fatal, trial.message, 'candidate');
        candidate = null;
      } else {
        // Not retried: a missing candidate verdict costs one comparison, and
        // retrying would hold up the live verdict buyers are waiting on.
        logger.warn('candidate evaluation failed', {
          redditId: post.reddit_id,
          error: trial.message,
        });
      }
    }

    const {evaluation} = result;
    await recordEvaluation(sql, workerId, post.reddit_id, {
      isTarget: evaluation.isTarget,
      summary: evaluation.summary,
      price: evaluation.price,
      raw: evaluation.raw,
      promptVersionId: liveVersionId,
    });

    // A live target is reviewed when it is alerted. A post only the candidate
    // flagged never reaches the notify stage, so its review goes out here —
    // once, since 'rejected' is terminal and no other stage claims it again.
    if (
      candidateVerdict?.isTarget
      && !evaluation.isTarget
      && settings.telegramDevChatIds.length > 0
    ) {
      await sendReview(deps, settings.telegramDevChatIds, post.reddit_id, {
        subreddit: post.subreddit,
        summary: candidateVerdict.summary || post.title,
        price: candidateVerdict.price,
        url: post.url,
        title: post.title,
      });
    }

    logger.event('post_evaluated', {
      ...postFields,
      verdict: evaluation.isTarget ? 'target' : 'rejected',
      ...(evaluation.isTarget ? {} : {rejectReason: 'not_target'}),
      summary: evaluation.summary,
      price: evaluation.price,
      reasoning: evaluation.reasoning,
      ...(candidateVerdict
        ? {
          candidateVersionId,
          candidateVerdict: candidateVerdict.isTarget ? 'target' : 'rejected',
          candidateReasoning: candidateVerdict.reasoning,
        }
        : {}),
    });
  }

  return true;
}
