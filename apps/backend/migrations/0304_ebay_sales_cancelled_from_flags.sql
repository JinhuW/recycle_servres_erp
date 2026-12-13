-- 0299 backfilled ebay_cancelled_at only from the sync's dismissals, which
-- cover Detected sales. A Confirmed sale the sync flagged as cancelled before
-- that release has its record only in the flags the sync carries forward in
-- ebay_connection.last_result, so restore would let it back in.
UPDATE ebay_sales s
   SET ebay_cancelled_at = f.seen_at
  FROM (
    SELECT DISTINCT ON (flag->>'saleId') flag->>'saleId' AS sale_id, (flag->>'seenAt')::timestamptz AS seen_at
      FROM ebay_connection c,
           jsonb_array_elements(CASE WHEN jsonb_typeof(c.last_result->'flags') = 'array'
                                     THEN c.last_result->'flags' ELSE '[]'::jsonb END) AS flag
     WHERE flag->>'reason' = 'cancelled_after_confirm' AND flag->>'seenAt' IS NOT NULL
     ORDER BY flag->>'saleId', (flag->>'seenAt')::timestamptz
  ) f
 WHERE s.id::text = f.sale_id AND s.ebay_cancelled_at IS NULL;
