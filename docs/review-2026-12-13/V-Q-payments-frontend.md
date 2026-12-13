# Verdicts Q (payments frontend)
Q1 CONFIRMED pre_existing (stale reload; base has same chain). Fix: reload/afterMutation read params/pinned via ref.
Q2 CONFIRMED important 097e4c9d (made worse): Link… popover list maxHeight 360 inside overflow:hidden outer capped by pos.maxHeight; ~140px unreachable on <770px viewports; DesktopPayments.tsx:1873,1876,1906; popoverPlacement.ts:44-49. Fix flex column list flex:1 min-height:0.
Q3 CONFIRMED important 1ed6ebf0: RS-706 ask after commission money-in entry (SavedEntry has no direction; check() true on old paid-out). DesktopEditOrder.tsx:481-483,1299-1302; useCommissionPayments.ts:11-12; OrderDetail.tsx:1950/1960; ticket says no ask when not paid-out. Fix: add direction to SavedEntry, gate r.created && r.direction==='out'.
Q4 CONFIRMED nit 097e4c9d: drawer not closed on Back/unpin.
Q5 CONFIRMED nit 097e4c9d: .pay-drawer width loses to .acct-drawer.
