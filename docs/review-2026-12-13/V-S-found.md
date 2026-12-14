# Verdicts S (found stock) - all CONFIRMED
S1 important 3fdd16eb: existing found lookup no status filter (inventory.ts:1751-1756), UPDATE qty+N status reset (1761); Sold lot qty=last sale (sellOrderStatus.ts:487-488); reopen soldOut false -> 7 (279,300); qty_purchased CHECK violation on partial transfer (2056-2057; 0088:12) -> 500; held Done lot reset to Reviewing (orderAdvance.ts:267-268). Fix: skip Sold found lots (new lot), move qty_purchased with qty.
S2 important 3fdd16eb: dashboard commission tile (dashboard.ts:93 costed, 123-125) + me.ts:30-35 profile count found sales; members.ts:109 & po-cost.ts:125 filter. Fix AND ol.found_of IS NULL in commission FILTER and me.ts join.
S3 important 3fdd16eb: ON DELETE CASCADE found_of (0301:7); PO PATCH removeLineIds guards only doomed (patch.ts:627,634,643); transfer discard (inventory.ts:2374-2378,2408). Reviewing PO can hold found lots. Fix: include found_of = ANY(doomed) or RESTRICT.
S4 important 3fdd16eb: lock order PO->S->SO->F vs orderLocks.ts:16; sellOrders.ts:932 SO FOR UPDATE then sellOrderCreate.ts:55-56 lots; 40P01 not retried -> 500. (Pack mode only on untick-restore path.) Fix: lock SO right after PO lock; lock S,F ORDER BY id.
S5 important 3fdd16eb: SO editor maxQty: qty for found line (DesktopSellOrders.tsx:1563), prompt free = source cap (2190,2210); route reuses found lot w/o free check (inventory.ts:1758-1762) -> phantom units. Fix: return found lot free qty, seed maxQty.
S6 nit 3fdd16eb: qty input snaps to 1 -> 13 (DesktopInventoryEdit.tsx:1174; DesktopSellOrders.tsx:2657); confirm shows 13.
S7 nit 3fdd16eb: line_found sellOrder id visible to purchaser (inventory.ts:1804-1807; detail.ts:394-399; OrderActivityLog.tsx:213).
S8 nit 3fdd16eb: home.ts:177 lines count & orderCategory.ts:48 include found lots.
