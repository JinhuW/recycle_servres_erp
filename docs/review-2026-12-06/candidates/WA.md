WA-1 anthropic.ts:154 pause_turn legs aborted by deadline throw without usage -> cost cap undercounts; retries pay again. RS-643 (raised) medium
WA-2 routes/tracker.ts:212 redditapis key removable while poll_source=webhook depends on it (no 409). RS-631 medium
WA-3 llm.ts:244 JSON re-ask without web tool & without citations -> sourceUrls fabricated or null; cached forever. RS-643 low
WA-4 aiModels.ts:265 sync retry of removal lacks post-push guard -> tracker loses newly saved key, ERP shows synced. pre-existing low
WA-5 aiModels.ts:224 late PUT push after removal leaves key on tracker unrecorded. pre-existing low
WA-6 routes/tracker.ts:218 redditapis key DELETE deletes newer saved key row (no value match). RS-631 low
WA-7 workspace.ts:78 PATCH ai_models without refs runs unlocked -> pinDefaultModel overwrites reset. RS-643 low
