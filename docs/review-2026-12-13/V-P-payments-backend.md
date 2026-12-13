# Verdicts P (payments backend) - all non-refuted
P1 CONFIRMED important cc027d1a: transfer passthrough only while unlinked (0300:55-62); joinRefusal (bankTx.ts:942-960) and join-candidates (799-806, sorts same-amount first :807) ignore category; spread payments.ts:157-165; mercury.ts:76 ACH pull = transfer. Pull added to linked PAY-1 -> counts -> PO paid doubled (2,480) or 0 with paired deposit. Fix: pin passthrough_manual=TRUE on transfers /join moves, or limit exemption to pair's same-sign PayPal leg.
P2 CONFIRMED important cc027d1a: autoPair/transferPair (sync.ts:474,485,556) lack "payment has other members" exclusion that match.ts:240-241 has -> merge folds other charge into manager's payment + PO link. Fix: add exclusion.
P3 CONFIRMED important cc027d1a: passthrough_manual not reset on /leave (bankTx.ts:1034-1041), partial /join (997-1004), unpair split, dissolve; payments.ts:30-33 fallback vs match.ts:205, bankTx.ts:573-575, orderTxnRule.ts:98. Fix reset on every move or readers use fallback.
P4 CONFIRMED important 097e4c9d: drawer toggle on lone txn (DesktopPayments.tsx:1502, 1510-1515); server /passthrough bankTx.ts:1064-1073 no group-size check. Fix restore legs.length>1 + server refuse lone.
P5 CONFIRMED important cc027d1a: partial /join UPDATE bankTx.ts:997-1004 no no_auto_link tombstone (vs /leave :1040); autoLink sync.ts:757,717 relinks all of PAY-3 to PO-1.
P6 CONFIRMED important(limited) cc027d1a: hasMatchFrag on row amount (match.ts:114,145; bankTx.ts:289, Suggested 496-502) vs badge total (bankTx.ts:313,382).
P7 PLAUSIBLE important cc027d1a: /join target resolved before lock (bankTx.ts:975-983), no re-check.
P8 CONFIRMED nit cc027d1a: numeric paymentNo 1e21 -> 500 (bankTx.ts:966; paymentTxnNo.ts:16 says capped).
