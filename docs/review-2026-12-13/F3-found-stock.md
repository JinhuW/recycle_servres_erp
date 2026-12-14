# F3 Found stock RS-715 (8 candidates, all 3fdd16eb)
1. Adding found units to a Sold found lot revives last sale qty as phantom stock; existing lookup has no status filter (inventory.ts:1753); UPDATE qty=qty+N, status reset (1761); qty_purchased not moved -> later partial transfer violates CHECK (qty_purchased>0) -> 500; Done found lot reset to Reviewing. Fix: skip Sold/held lots, insert fresh; move qty_purchased; never move status backwards.
2. Dashboard realized commission tile (dashboard.ts:123-125) and Profile stats (me.ts:28-35) count found-unit sales at $0 cost (members.ts:109 filters found_of IS NULL; po-cost.ts:60). Also dashboard.ts:386 recent activity rows. Fix filter found_of IS NULL.
3. ON DELETE CASCADE on found_of (0301:7) deletes found lots that delete guards (patch.ts:627,634,643 removeLineIds; transfer discard inventory.ts:2378,2408) never check -> found lot on open SO deleted silently.
4. Lock order: PO -> source lot -> sell order -> found lot violates documented orders -> sell_orders -> order_lines(sorted) (orderLocks.ts:16) -> deadlock 40P01 with Pack mode/SO save. inventory.ts:1728,1743,1755.
5. SO editor counts same found units twice: prompt 'free' = source lot cap only (DesktopSellOrders.tsx:2210); new draft line maxQty: qty (1563) not found lot's free qty -> asks to find again.
6. Found-qty input snaps empty to 1 -> backspace+3 = 13 (DesktopInventoryEdit.tsx:1174, DesktopSellOrders.tsx:2657); can't lower found lot on closed-book PO (doneLocked inventory.ts:1486/1493).
7. line_found PO event includes sellOrder id shown to purchaser (inventory.ts:1807; detail.ts:394-399 filter only archived; OrderActivityLog.tsx:213).
8. Found lots hidden from PO page/Review but counted in home.ts:177-179 review progress (3/4 forever) and orderCategory.ts:48 category (Mixed forever).
Clean: manager-only, id validated, PO lock serializes finds, fee/cost no div0, most totals exclude found lots.
