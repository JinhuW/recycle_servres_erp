# Batch V11: ERP AI keys/providers and tracker key routes (RS-643 b0eb6f00/871ddeb8, RS-630 b3d017e3, RS-631 cd8b40be; on main)
Context: apps/backend/src/ai/{keys,llm,trackerUsage}.ts, ai/providers/{anthropic,openai}.ts, routes/aiModels.ts, routes/tracker.ts, lib/trackerSecrets.ts, routes/workspace.ts, services/poAiReview.ts, lib/poReview.ts; tracker partner trackers/reddit/src/{api.ts,loops/vendorSync.ts,settings.ts}.

## WA-1  apps/backend/src/ai/providers/anthropic.ts:36-37, 150-165; ai/llm.ts ~213-216, ~233; poAiReview.ts ~172, ~364; poReview.ts ~15
Claim: in the pause_turn (web search) loop, a leg aborted by the caller's deadline (or an APIError) throws without the usage accumulated from finished legs; askOnce reports usage only for Empty/Refusal/IncompleteTurn errors; ask() retries timeouts from scratch. So PO-review lookup spend that ends in a timeout never reaches Budget.costUsd -> the per-PO cost cap (maxCostPerPoUsd) and po_ai_reviews.cost_usd under-count. b0eb6f00 raised MAX_LEGS 3 -> 6 with the deadline as the real stop.
## WA-2  apps/backend/src/routes/tracker.ts:212-219; trackers/reddit/src/loops/vendorSync.ts ~60-62; settings.ts ~8-9; root AGENTS.md "Refuse to remove it (409) while a setting still uses it."
Claim: DELETE of the redditapis.com key has no in-use check, though the tracker's poll_source='webhook' depends on it (poll loop idle in webhook mode; vendor sync returns early without a key) -> new/re-enabled subreddits never reach the vendor monitor; no posts.
## WA-3  apps/backend/src/ai/llm.ts:244-250; anthropic.ts ~164; poReview.ts ~76-84; poAiReview.ts ~256-257
Claim: the JSON re-ask is sent without the web-search tool and with only the first reply's text (search results and citation URLs dropped), but the prompt still asks for sourceUrls -> null lookups (wasted spend) or URLs from memory, cached permanently (ON CONFLICT DO NOTHING).
## WA-4  apps/backend/src/routes/aiModels.ts:255-266 vs :224-234
Claim: POST /api/ai/keys/:provider/sync (retry a removal the tracker missed) pushes DELETE with no lock and no post-push guard; a key saved concurrently can be deleted on the tracker while the ERP marks it synced.
## WA-5  apps/backend/src/routes/aiModels.ts:224-234, ~154-155; ai/keys.ts ~178-181, ~283-284
Claim: a PUT push still in flight when a removal commits can land after the removal's DELETE push -> tracker keeps the key; recordSync updates 0 rows (row gone); nothing records that the tracker holds a key the ERP deleted.
## WA-6  apps/backend/src/routes/tracker.ts:213-218 vs :177-178
Claim: removing the redditapis key pushes the removal, then `DELETE FROM tracker_secrets WHERE name = ...` without matching the value -> a key saved in between is deleted from the ERP while the tracker holds it; Retry says nothing to sync.
## WA-7  apps/backend/src/routes/workspace.ts:78-79; ai/keys.ts ~82, ~113-121
Claim: PATCH /api/workspace takes lockAiConfig only when the body names a model ref; resetting all AI model picks to default ({ai_models:{default:null}}) runs unlocked, and a concurrent key save's pinDefaultModel (read-then-upsert whole ai_models) overwrites the reset.
