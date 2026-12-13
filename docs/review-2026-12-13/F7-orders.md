# F7 Orders qty basis + RS-704 (6 candidates)
1. = F3#1 (found lot Sold reuse -> phantom stock; qty_purchased not moved). inventory.ts:1751-1761. 3fdd16eb.
2. Review mode stockQty = ol.qty on Sold line (last sale size not 0) -> Approve needs phantom units confirmed or zeroing PATCH hits Sold refusal (409). detail.ts:95; DesktopBoxCheck.tsx:817,1598; patch.ts:694. e6907938.
3. Apply count computes sold units from page-load stale stock (boughtForCount = counted + qty - shelfQty) -> sale after load subtracted twice; expectQty guards bought only. DesktopBoxCheck.tsx:278; boxCheck.ts:40; patch.ts:703,708. e6907938. Fix: send expectStockQty.
4. Approve zeroing partly sold serial line now sends sold count >0 -> serialIssue 400 (serial count must equal qty) / DDR5 requires serials. DesktopBoxCheck.tsx:694; patch.ts:274,288; serials.ts:38. e6907938.
5. PATCH /api/inventory/:id still changes Sold lot qty -> rewrites PO bought qty, goods total, commission. inventory.ts:1528,1532; guards 1473-1497. pre-existing.
6. Mobile draft flow never sends expectQty -> reverted Draft partly sold line 409 qtyStale forever. MobileApp.tsx:602; orderSubmit.ts:101; patch.ts:703. e6907938.
