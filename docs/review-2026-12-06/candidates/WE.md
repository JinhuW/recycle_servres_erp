WE-1 ebayPartQuery.ts:83 ebayTitleMatches substring of canonical (no boundary) -> E5-2680 priced from E5-2680 v4 etc. RS-684 high
WE-2 marketPrices.ts:30 MULTI_UNIT regex rejects x16/x8/X710/5950X -> parts never priced. RS-684 high
WE-3 marketPrices.ts:143 one 400 part stops the price refresh forever (poison row heads every batch). RS-684 medium
WE-4 publish.ts:316 ebayStillSells treats EBAY_ENDED/INACTIVE/NOT_LISTED as selling -> End 422 forever; recheck clears. RS-640 medium
WE-5 routes/ebay.ts:1186 restore of eBay-cancelled confirmed sale allowed -> Confirm raises new SO. RS-640/673 medium
WE-6 sync.ts:122 cancelled order with unlinked hand record never flagged. pre-existing medium
WE-7 routes/ebay.ts:698 relink drops offer id of a still-live published item. RS-673 medium
