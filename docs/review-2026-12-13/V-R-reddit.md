# Verdicts R (reddit/AI) - all pre_existing
R1 CONFIRMED pre_existing: poReview filter skipped when sources [] (poReview.ts:83; llm.ts:238, doc 188-190; anthropic.ts:128). RS-712 promise doesn't hold for Anthropic no-pages case.
R2 CONFIRMED pre_existing: trial on live model blocks live (evaluate.ts:115,133,183,275-276; prompts.ts:44). README/comment promise opposite.
R3 CONFIRMED pre_existing: failing_since not cleared on idle (vendorSync.ts:61,63,83,92; watch.ts:290,297,298).
R4 PLAUSIBLE pre_existing: 403 billing needs limit_source.
R5 PLAUSIBLE pre_existing: 404 run-wide.
R6 CONFIRMED pre_existing: removal marker race (keys.ts:195-199; aiModels.ts:173,222-224,241).
