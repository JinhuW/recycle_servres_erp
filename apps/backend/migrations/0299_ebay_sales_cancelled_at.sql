-- When the eBay sync saw the buyer's order cancelled, whatever the sale's
-- status was then. A Confirmed sale keeps its status (a manager closes its
-- sell order), and closing it dismisses the sale without saying why, so the
-- cancellation needs a record of its own: restore refuses a sale that has one.
ALTER TABLE ebay_sales ADD COLUMN ebay_cancelled_at TIMESTAMPTZ;

-- Sales the sync already dismissed for a cancellation carry it too.
UPDATE ebay_sales s
   SET ebay_cancelled_at = e.created_at
  FROM (
    SELECT DISTINCT ON (detail->>'saleId') detail->>'saleId' AS sale_id, created_at
      FROM ebay_listing_events
     WHERE kind = 'sale_dismissed' AND detail->>'via' = 'sync'
     ORDER BY detail->>'saleId', created_at
  ) e
 WHERE s.id::text = e.sale_id AND s.ebay_cancelled_at IS NULL;
