# F2 Payments frontend + RS-706 (6 candidates)
1. Drawer shows passthrough toggle on a payment's only transaction (RS-711 had row.legs.length>1 guard, "a lone one always counts as itself"); marking it passthrough -> PO reads unpaid (linkedPaidFrag/hasLiveCostPayment/ledger exclude passthrough) while Payments total falls back to display amount (payments.ts:30-33). DesktopPayments.tsx:1502. 097e4c9d. Fix: restore guard or server refuses.
2. Mutation reload with stale filters (act->afterMutation captured from old render) replaces newer list; feedPin stale pin. DesktopPayments.tsx:515-516, 462-469, 539-540. pre-existing (6791c560 worsens).
3. Link... suggestions list inner maxHeight 360 inside outer popover capped with overflow:hidden -> bottom unreachable on short screens. DesktopPayments.tsx:1906,1873,1876. 097e4c9d worse.
4. RS-706 ask after entry that's not a paid-out commission (checks any paid-out commission exists). DesktopEditOrder.tsx:483,1302; useCommissionPayments.ts:11; OrderDetail.tsx:1950. 1ed6ebf0. Confirm moves PO to Done on a refund.
5. Drawer not cleared when route unpins / moves to pin with no rows. DesktopPayments.tsx:487,494,846. 097e4c9d.
6. .pay-drawer width 580 never applies (.acct-drawer 520 from later-loaded accounting.css wins). desktop.css:3491. visual. 097e4c9d.
