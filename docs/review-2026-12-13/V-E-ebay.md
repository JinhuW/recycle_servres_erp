# Verdicts E (eBay)
E1 PLAUSIBLE pre_existing: 0299:13 backfill only sync-dismissed; pre-deploy flagged Confirmed sales keep NULL -> Restore. Data question. Fix follow-up migration from flags seenAt.
E2 CONFIRMED important 7deae7ff: LAST_TOKEN_DIGITS (ebayPartQuery.ts:79,109-110; MACHINE_TITLE 86-92) refuses HP spares/vendor PNs w/ ProLiant/PowerEdge/ThinkSystem/EliteBook/laptop titles; docstring 99-100 says vendor PN matches anywhere; marketPrices.ts:78-82 sets ebay_price NULL. node -e verified 850880-001, MZ7LM960HCHP-00003, 05-25699-00, L62758-601, 937236-855 all refused (old accepted). Fix: strict path only for model-shaped queries (short family token before digits).
E3 CONFIRMED pre_existing: Mark sold/Restore dup checks skip Dismissed (ebay.ts:943-948, 1205-1209). Fix add OR ebay_cancelled_at IS NOT NULL.
E4 CONFIRMED nit 7deae7ff: multi-unit regex drops 'x 2', 'x2', '(x4)' (ebayPartQuery.ts:128,130).
E5 CONFIRMED pre_existing: Queued hand link while eBay unavailable drops offer id (ebay.ts:693,699,707,712,737,795).
E6 PLAUSIBLE pre_existing: NOT_LISTED selling (publish.ts:313,301).
