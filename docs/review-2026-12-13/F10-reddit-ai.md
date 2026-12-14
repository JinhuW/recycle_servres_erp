# F10 Reddit tracker + AI keys (6 candidates)
1. PO review part lookup keeps model's URLs when Anthropic search returns no pages (errors/none): poReview.ts:83 `fetched.size === 0 ||` keeps all; llm.ts:238 sources ?? [] conflates "can't report" with "found none"; anthropic.ts:128. Cached forever in part_number_lookups (poAiReview.ts:255). 53a065ef partial fix of WA-3. Fix: keep sources undefined vs [].
2. Prompt trial on live model: candidate fatal -> model:<provider>:<id> block = live model key -> live judging stops 5 min. evaluate.ts:115,133,183,275-276; prompts.ts:44. c42056eb partial fix WR-2.
3. Vendor drift alert pages at once when webhook mode resumes after idle while failing (failing_since never cleared on idle). vendorSync.ts:61,63,92; watch.ts:290,298. c42056eb partial WR-4.
4. OpenRouter 403 billing only if error.metadata.limit_source (openrouter.ts:16,24); key-limit 403 w/o metadata -> posts fail. c42056eb. Unconfirmed API shape.
5. Vendor 404 on misspelled subreddit stops every pass (RUN_WIDE_4XX includes 404, vendorSync.ts:192). 53a065ef. Unconfirmed.
6. AI key push landing after removal loses marker: recordSync ON CONFLICT DO NOTHING (keys.ts:196-199), settleRemoval deletes unconditionally (aiModels.ts:173). Narrow window. c42056eb.
