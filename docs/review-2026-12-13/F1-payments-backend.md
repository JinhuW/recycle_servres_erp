# F1 Payments backend (7 candidates, all cc027d1a)
1. Generated passthrough: transfer is passthrough only while unlinked (0300:57,62). /join, join-candidates don't check category; /link refuses only when all are transfers (bankTx.ts:646); spreadPaymentStateTx/linkPaypalTxnToOrder write link to every member (payments.ts:165, sync.ts:717) -> unpaired transfer member flips to Counts -> PO paid doubled (or cancels to 0 with funding deposit). Fix: keep linked transfer passthrough unless PayPal leg of pair; or pin passthrough_manual on join.
2. autoPair/transferPair treat a manager-joined transaction (pair_id NULL, no no_auto_pair) as free -> pairs with another charge -> mergePaymentsTx pulls it into manager's payment with PO link (sync.ts:474,485,556); counterpartyRuleTargetFrag has the guard (match.ts:238-241). Fix: skip legs whose payment holds others or set no_auto_pair on /join.
3. passthrough_manual survives move to another payment (/leave, partial /join, /unpair split, sync dissolve) -> all-passthrough payment shows amount (paymentTotalFrag fallback payments.ts:32-33) but PO counts 0 (match.ts:205, orderTxnRule.ts:98). bankTx.ts:1034-1040. Fix: reset on payment change; make readers agree with fallback.
4. Partial /join moves linked txn without no_auto_link tombstone (bankTx.ts:997,1003 vs 1040) -> autoLink links target payment back to old PO.
5. hasMatch=1 filter/Suggested tile match display txn amount (match.ts:145 amountDateFrag) while badge uses payment total (bankTx.ts:289,382,501) -> drift.
6. /join picks target txn before locks (bankTx.ts:977-983) -> race merges into wrong payment.
7. Numeric paymentNo skips 15-digit cap -> 1e21 -> 500 (bankTx.ts:966).
Sound: migration paid figures unchanged; numbering trigger; requireManager on all routes.
