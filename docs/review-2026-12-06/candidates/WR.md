WR-1 openrouter.ts:9 OpenRouter key-limit/budget refusals are 403 (limit_source) -> treated as per-post moderation -> every post fails after 5 attempts; RS-630 deferral not applied. RS-630 medium (docs disagree 402 vs 403)
WR-2 evaluate.ts:252 candidate trial fatal blocks the live model (providerBlocks keyed by provider). RS-630 medium
WR-3 vendorSync.ts:141 partial pass failure skips status write -> false 'not on monitor' alert, later subs never tried. RS-631 medium
WR-4 watch.ts:298 vendor drift 'failing' measured from stale last_ok_at -> pages immediately after idle. RS-631 low
