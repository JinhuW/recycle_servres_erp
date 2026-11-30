# An eBay sale that arrived after its listing closed could not be confirmed

**Symptom.** On the eBay desk, **Confirm sale** on a card under Sales to
confirm answers 409 *a Ended listing takes no sales — it has to be on eBay*
(or *a Sold listing…*, or *N sold but the listing has only M left*). The only
button that works is **Not this listing**, so the sale is dismissed, no sell
order is raised, and the unit goes back on the shelf to be sold again.

**Cause.** The order sync matches orders against listings that ended or sold
out up to 60 days ago, on purpose: a buyer can pay just before a listing comes
down. Confirming, though, refused every listing that wasn't Listed, and every
sale larger than the listing's remainder. The sync raised sales that the desk
could not accept.

Two things made the same sale count twice instead: Mark sold took a sale
without its eBay order #, so the sync could not tell its own copy from the
hand record; and pressing Mark sold with the order # of a sale already waiting
under Sales to confirm made a second row.

**Fix (v1.490.0).** A sale the sync reported confirms on a Listed, Sold or
Ended listing. Units the listing no longer holds come out of the lot's free
stock through the ordinary sell-order check, and the listing's `qty` grows by
them, so `qty` less the confirmed sales never goes negative. If the lot can't
supply them the 409 names the holder. Mark sold requires the order # and
refuses one already on the listing. A dismissed sale can be restored
(Sales to confirm ▸ Show dismissed sales).

**Find what it already cost.** All read-only; run against prod.

**Q1: sales lost this way** (sync-detected, on a listing that had ended or
sold out, and dismissed by a person afterwards or still stuck waiting):

```sql
SELECT s.id                AS sale_id,
       s.status            AS sale_status,
       s.listing_id,
       el.status           AS listing_status,
       el.end_reason,
       COALESCE(el.ended_at, el.sold_out_at) AS listing_closed_at,
       s.qty, s.unit_price, s.fees, s.ebay_order_id, s.buyer, s.sold_at,
       d.created_at        AS dismissed_at,
       u.name              AS dismissed_by,
       d.note              AS dismiss_note,
       l.order_id || ' #' || l.product_no AS lot,
       l.status            AS lot_status,
       l.qty               AS lot_qty_now
FROM ebay_sales s
JOIN ebay_listings el ON el.id = s.listing_id
LEFT JOIN order_lines l ON l.id = el.inventory_id
LEFT JOIN LATERAL (
  SELECT e.created_at, e.note, e.actor_id
  FROM ebay_listing_events e
  WHERE e.listing_id = s.listing_id AND e.kind = 'sale_dismissed'
    AND e.detail->>'saleId' = s.id::text
  ORDER BY e.created_at DESC LIMIT 1
) d ON TRUE
LEFT JOIN users u ON u.id = d.actor_id
WHERE s.ebay_line_item_id IS NOT NULL            -- reported by the sync
  AND s.sell_order_id IS NULL                    -- never became a sell order
  AND el.status IN ('Ended', 'Sold')
  AND (
        s.status = 'Detected'                    -- still stuck: Confirm answers 409 today
     OR (s.status = 'Dismissed'
         AND d.actor_id IS NOT NULL              -- a person dismissed it (the sync's own "cancelled on eBay" has no actor)
         AND d.created_at >= COALESCE(el.ended_at, el.sold_out_at))  -- after the listing had closed
      )
ORDER BY s.sold_at;
```
A row with `dismissed_at` *before* `listing_closed_at` is excluded on purpose:
that was a real "not this listing" on a live listing. Check each remaining row
against the order on eBay (Seller Hub ▸ Orders, by `ebay_order_id`): if eBay
shows it cancelled or refunded, nothing was lost.

**Q2: sales recorded twice**, a hand record plus the sync's copy:

```sql
SELECT m.listing_id,
       CASE WHEN m.ebay_order_id IS NOT NULL THEN 'same order #' ELSE 'same qty within 7 days' END AS why,
       m.id AS hand_sale, m.ebay_order_id AS hand_order_no, m.qty, m.unit_price AS hand_price, m.sold_at AS hand_sold_at,
       m.sell_order_id AS hand_sell_order, mso.status AS hand_so_status,
       y.id AS sync_sale, y.status AS sync_sale_status, y.ebay_order_id AS sync_order_no,
       y.unit_price AS sync_price, y.sold_at AS sync_sold_at,
       y.sell_order_id AS sync_sell_order, yso.status AS sync_so_status
FROM ebay_sales m
JOIN ebay_sales y ON y.listing_id = m.listing_id AND y.id <> m.id
LEFT JOIN sell_orders mso ON mso.id = m.sell_order_id
LEFT JOIN sell_orders yso ON yso.id = y.sell_order_id
WHERE m.ebay_line_item_id IS NULL AND m.status = 'Confirmed'          -- typed by hand, never linked
  AND y.ebay_line_item_id IS NOT NULL AND y.status IN ('Detected', 'Confirmed')
  AND (
        upper(regexp_replace(m.ebay_order_id, '[#[:space:]]', '', 'g')) = y.ebay_order_id
     OR (m.ebay_order_id IS NULL AND m.qty = y.qty
         AND m.sold_at BETWEEN y.sold_at - interval '7 days' AND y.sold_at + interval '7 days')
      )
ORDER BY m.listing_id, m.sold_at;
```
`sync_sale_status = 'Confirmed'` with both sell orders open or Done is a
doubled sale. `'Detected'` is a duplicate waiting to happen.

**Q3: listings whose books say more sold than was listed** (a cross-check for both):

```sql
SELECT el.id, el.status, el.qty AS listed,
       SUM(s.qty) FILTER (WHERE s.status = 'Confirmed') AS confirmed,
       SUM(s.qty) FILTER (WHERE s.status = 'Detected')  AS waiting
FROM ebay_listings el JOIN ebay_sales s ON s.listing_id = el.id
GROUP BY el.id, el.status, el.qty
HAVING COALESCE(SUM(s.qty) FILTER (WHERE s.status = 'Confirmed'), 0) > el.qty
ORDER BY el.id;
```

**Q4: listings that may be live on eBay while the ERP says To post.**
Before v1.490.0 there was no record of a failed publish, so compare by SKU:

```sql
SELECT id, ebay_sku, qty, list_price, created_at FROM ebay_listings WHERE status = 'Queued' ORDER BY created_at;
```
Look each `ebay_sku` (`RS-EB-n`) up in Seller Hub ▸ Listings ▸ Active (search
by custom label / SKU). Any that is active: open it on the desk and press
**Publish** — the retry records it (before and after v1.490.0).

**Repair through the UI**

| Found by | Before v1.490.0 is deployed | From v1.490.0 |
|---|---|---|
| Q1, sale real on eBay, unit still in the lot | A manager creates the sell order by hand: Sell orders ▸ New, customer **eBay**, the lot from Q1, qty and price from the row, note `eBay sale from EB-n · eBay order <no> · fees $x`, move it to Awaiting payment. Then leave the sale row dismissed. | eBay desk ▸ Sales to confirm ▸ **Show dismissed sales** ▸ **Restore to confirm** ▸ **Confirm sale**. The sell order, the note and the listing history are written for you. (If a hand-made order from the left column already exists, don't restore: it would be a second order.) |
| Q1, unit already sold to someone else | Cancel the order on eBay (out of stock) and refund; nothing to record. | Same; if the sale was restored, the next sync dismisses it when eBay shows the cancellation, or press Not this listing. |
| Q2, `sync_sale_status = 'Detected'` | Press **Not this listing** on that card (it is the copy). | Press **Same sale** on the card: the hand record takes the order # and fees. |
| Q2, both Confirmed, neither order Done | A manager closes the **hand** record's sell order (Sell orders ▸ the order ▸ Close, reason: the "entered by mistake / duplicate" one). Closing undoes that sale, so the listing gets the unit back and matches eBay again; the sync's order keeps the order # and fees. | Same. |
| Q2, both Confirmed, one order Done | Close the one that is **not** Done. If both are Done, the second was paid for nothing real: open an after-sales case on it or correct it with the owner; the ERP won't let a Done order be closed. | Same. |
| Q3 rows not explained by Q2 | eBay sold more than was listed: check the lot's stock check panel (on hand / held / sellable) and count the shelf. | From v1.490.0 the listing's qty is raised when such a sale is confirmed, so Q3 stays empty. |

Close a duplicate's sell order with the close reason `duplicate`. After
repairing, run Q1 to Q3 again: they should return nothing, apart from Q1 rows
that were cancelled on eBay.
