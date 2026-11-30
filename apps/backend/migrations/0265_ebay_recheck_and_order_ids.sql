-- A published listing that had sold out and got a unit back (its sale's sell
-- order was closed) may no longer be for sale on eBay: eBay took the item
-- down when the last unit sold. The ERP can't ask eBay from inside the
-- sell-order close, so it marks the listing and the order sync asks
-- (ebay/sync.ts → recheckReleased), ending it when eBay no longer sells it.
ALTER TABLE ebay_listings ADD COLUMN ebay_recheck BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX ebay_listings_recheck_idx ON ebay_listings(id) WHERE ebay_recheck;

-- Order numbers typed by hand are stored as the sync stores eBay's own (no
-- "#", no spaces, upper case), so the sync's exact match finds them.
UPDATE ebay_sales
   SET ebay_order_id = NULLIF(upper(regexp_replace(ebay_order_id, '[#[:space:]]', '', 'g')), '')
 WHERE ebay_line_item_id IS NULL AND ebay_order_id IS NOT NULL
   AND ebay_order_id <> upper(regexp_replace(ebay_order_id, '[#[:space:]]', '', 'g'));
