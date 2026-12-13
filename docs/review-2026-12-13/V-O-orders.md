# Verdicts O (orders) - all CONFIRMED
O1 important e6907938: detail.ts:95 stock_qty = ol.qty for Sold line (last sale size); Sold lines possible on Reviewing PO; Approve requires confirming phantom units or zeroing hits patch.ts:694 409. Fix CASE WHEN status='Sold' THEN 0 or exclude Sold lines.
O2 pre_existing (narrowed by e6907938): apply count stale stock double subtract.
O3 pre_existing (refusal form changed): Approve zeroing serial lines 400.
O4 pre_existing: inventory PATCH Sold lot qty.
O5 important e6907938: mobile draft path never sends expectQty -> 409 qtyStale forever (MobileApp.tsx:497-502,598,602,605,702-716; orderSubmit.ts:101; patch.ts:698,703-704). Fix: carry loaded qty on DraftLine, send expectQty.
