DB-1 checks.ts:87 Review mode PUT /checks caps counted at order_lines.qty (stock) while detail now serves bought qty; Apply N PATCHes bought => shrinks stock. RS-688. high
DB-2 patch.ts:683 sold-out guard skipped when qty_purchased NULL (single-sale sellout / hand-set Sold) -> qty of Sold line rewritable. RS-688. high
DB-3 patch.ts:683 meaning of lines[].qty changed (stock->bought); editor echoes qty on every dirty line; stale pages across deploy rewrite partly-sold lines. RS-688. low
DB-4 patch.ts:789 qty to 0 with qty_purchased set & nothing sold -> qty_purchased=0 violates CHECK>0 -> 400; Approve blocked. pre-existing. medium
DB-5 refusal.ts:79 qtyBelowSold leaks sold counts to purchasers (role-agnostic). RS-688. low
