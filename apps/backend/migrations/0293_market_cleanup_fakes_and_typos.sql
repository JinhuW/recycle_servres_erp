-- 0293: Market list cleanup the owner approved on 2026-12-04.
--
-- 1. Rows that are not products: a sell order's row numbers typed into the
--    part-number cell (1–7), a smoke test's row, and n/a / Msi. Only the
--    Market row and its price history go; the lines that carry those values
--    keep them.
-- 2. One part typed two ways. A scanned label reads a zero as the letter O
--    (M393A2K40BB1-CRCOQ) or a capital I as 1 (…2G3D1Q1), and each spelling
--    opened its own Market row with its own price. Which way is right depends
--    on the maker: Samsung DDR3/DDR4 and Kingston end in zeros (-CRC0Q, -CK0,
--    .A00G), Samsung DDR5 ends in the letter O (-CQKOL, -CWMOL), ADATA starts
--    with it (AO1P), and Micron's suffix is QI. A few others are a stray word
--    or a slip of the keyboard. The list is explicit; nothing is guessed here.
--    A typo row is merged into the correct row when one exists (its price
--    history moves over, as 0110 did), else it is re-spelled in place. The
--    lines that carry the typo are re-spelled too, so the typo doesn't come back
--    the next time one of them is read.
-- 3. Two rows whose label is a hash (b5faf289) instead of the part.
--
-- Exact matches throughout, so a re-run, or a database without these rows,
-- changes nothing.

CREATE TEMP TABLE _fix (loser_pn TEXT PRIMARY KEY, win_pn TEXT NOT NULL) ON COMMIT DROP;
INSERT INTO _fix (loser_pn, win_pn) VALUES
  -- Samsung DDR3 / DDR4: zeros.
  ('M378A1G44ABO-CWE',   'M378A1G44AB0-CWE'),
  ('M378A5244CBO-CVF',   'M378A5244CB0-CVF'),
  ('M378B5173DB0-CKO',   'M378B5173DB0-CK0'),
  ('M386A4G40DMO-CPBOQ', 'M386A4G40DM0-CPB0Q'),
  ('M392B2G70BMO-CKO',   'M392B2G70BM0-CK0'),
  ('M393A2G40DB0-CPBOQ', 'M393A2G40DB0-CPB0Q'),
  ('M393A2G40EB1-CPBOQ', 'M393A2G40EB1-CPB0Q'),
  ('M393A2K40BB1-CRCOQ', 'M393A2K40BB1-CRC0Q'),
  ('M393A2K43DB3-CWECO', 'M393A2K43DB3-CWEC0'),
  ('M393A4K40BB1-CRCOQ', 'M393A4K40BB1-CRC0Q'),
  ('M393A4K40BB1-CRCOY', 'M393A4K40BB1-CRC0Y'),
  ('M393B1K70DH0-YKO',   'M393B1K70DH0-YK0'),
  ('M393B1K70PHO-YKO',   'M393B1K70PH0-YK0'),
  -- Samsung DDR5: a zero before the dash, the letter O after it.
  ('M323R2GA3EB0-CWM0L', 'M323R2GA3EB0-CWMOL'),
  ('M425R1GB4BB0-CQK0L', 'M425R1GB4BB0-CQKOL'),
  ('M425R1GB4BBO-CQKOL', 'M425R1GB4BB0-CQKOL'),
  ('M425R1GB4PB0-CWM0L', 'M425R1GB4PB0-CWMOL'),
  ('M425R2GA3BB0-CQK0L', 'M425R2GA3BB0-CQKOL'),
  ('M425R4GA3BB0-CQK0L', 'M425R4GA3BB0-CQKOL'),
  -- Kingston.
  ('9995712-004.A0OG',   '9995712-004.A00G'),
  ('KCP424SS8/8n kingston', 'KCP424SS8/8'),
  -- ADATA: the letter O.
  ('A01P24HC8T1-BPGS',   'AO1P24HC8T1-BPGS'),
  ('A01P26KCST2-BZISHC', 'AO1P26KCST2-BZISHC'),
  ('A01P32NCSV1-BEWS',   'AO1P32NCSV1-BEWS'),
  ('A02P24HC8T1-BTBS',   'AO2P24HC8T1-BTBS'),
  ('A02P32NC8W1-BD3SHC', 'AO2P32NC8W1-BD3SHC'),
  -- Micron: QI, and 1AR1.
  ('MTA18ASF2G72PDZ-2G3D1Q1', 'MTA18ASF2G72PDZ-2G3D1QI'),
  ('MTA36ASF4G72PZ-2G3D1Q1',  'MTA36ASF4G72PZ-2G3D1QI'),
  ('MTFDDAV512TBN-1ARIZABDA', 'MTFDDAV512TBN-1AR1ZABDA'),
  -- SK Hynix: N0 (zero) is the revision, as on its sibling rows.
  ('HMA81GU6CJR8N-XN NO AC', 'HMA81GU6CJR8N-XN N0 AC'),
  -- A stray suffix or a keyboard slip.
  ('MZ1LB960HAJQ-0E007-new', 'MZ1LB960HAJQ-0E007'),
  ('Mzvwb1t0hblr',           'MZVLB1T0HBLR'),
  ('SDS8SN8U-512G-1012',     'SD8SN8U-512G-1012');

-- 1. Not products.
DELETE FROM ref_prices
WHERE (category = 'Other' AND part_number IN ('1', '2', '3', '4', '5', '6', '7', 'n/a', 'Msi'))
   OR part_number = 'SMOKETEST-DUP-01';

-- 2. Pair each typo row with the correct row in its category, when there is one.
CREATE TEMP TABLE _pn_loser ON COMMIT DROP AS
SELECT r.id AS loser_id, f.loser_pn, f.win_pn,
       (SELECT w.id FROM ref_prices w
         WHERE w.part_number = f.win_pn AND w.category = r.category
         ORDER BY w.updated_at DESC, w.id LIMIT 1) AS win_id
FROM _fix f
JOIN ref_prices r ON r.part_number = f.loser_pn;

-- No correct row yet: the typo row becomes it, and is looked up on eBay again.
UPDATE ref_prices r SET
  part_number = l.win_pn,
  label = CASE WHEN r.label = l.loser_pn THEN l.win_pn ELSE r.label END,
  ebay_price = NULL, ebay_item_url = NULL, ebay_item_title = NULL,
  ebay_listed_at = NULL, ebay_checked_at = NULL, ebay_skip = NULL
FROM _pn_loser l
WHERE r.id = l.loser_id AND l.win_id IS NULL;

DELETE FROM _pn_loser WHERE win_id IS NULL;

-- A merge, as in 0110. Price history first: ref_price_events cascades.
UPDATE ref_price_events e SET ref_price_id = l.win_id
FROM _pn_loser l WHERE e.ref_price_id = l.loser_id;

UPDATE ref_prices w SET
  samples = GREATEST(w.samples, COALESCE((
    SELECT MAX(r.samples) FROM _pn_loser l JOIN ref_prices r ON r.id = l.loser_id
    WHERE l.win_id = w.id), 0)),
  target = COALESCE(w.target, (
    SELECT r.target FROM _pn_loser l JOIN ref_prices r ON r.id = l.loser_id
    WHERE l.win_id = w.id AND r.target IS NOT NULL ORDER BY r.updated_at DESC LIMIT 1)),
  low_price = COALESCE(w.low_price, (
    SELECT r.low_price FROM _pn_loser l JOIN ref_prices r ON r.id = l.loser_id
    WHERE l.win_id = w.id AND r.low_price IS NOT NULL ORDER BY r.updated_at DESC LIMIT 1)),
  high_price = COALESCE(w.high_price, (
    SELECT r.high_price FROM _pn_loser l JOIN ref_prices r ON r.id = l.loser_id
    WHERE l.win_id = w.id AND r.high_price IS NOT NULL ORDER BY r.updated_at DESC LIMIT 1)),
  avg_sell = COALESCE(w.avg_sell, (
    SELECT r.avg_sell FROM _pn_loser l JOIN ref_prices r ON r.id = l.loser_id
    WHERE l.win_id = w.id AND r.avg_sell IS NOT NULL ORDER BY r.updated_at DESC LIMIT 1))
WHERE w.id IN (SELECT win_id FROM _pn_loser);

-- last_price is a reading: the most recent across the pair wins, all three
-- columns from the same row.
UPDATE ref_prices w SET
  last_price        = b.last_price,
  last_price_at     = b.last_price_at,
  last_price_source = b.last_price_source
FROM (
  SELECT DISTINCT ON (x.win_id) x.win_id, r.last_price, r.last_price_at, r.last_price_source
  FROM (
    SELECT win_id, loser_id AS id FROM _pn_loser
    UNION ALL
    SELECT win_id, win_id FROM _pn_loser
  ) x
  JOIN ref_prices r ON r.id = x.id
  WHERE r.last_price_at IS NOT NULL
  ORDER BY x.win_id, r.last_price_at DESC
) b
WHERE w.id = b.win_id;

DELETE FROM ref_prices r USING _pn_loser l WHERE r.id = l.loser_id;

-- The lines that carry a typo, whether or not it had a Market row.
UPDATE order_lines o SET part_number = f.win_pn FROM _fix f WHERE o.part_number = f.loser_pn;
UPDATE sell_order_lines s SET part_number = f.win_pn FROM _fix f WHERE s.part_number = f.loser_pn;
UPDATE after_sales_case_lines a SET part_number = f.win_pn FROM _fix f WHERE a.part_number = f.loser_pn;
UPDATE order_check_extras x SET part_number = f.win_pn FROM _fix f WHERE x.part_number = f.loser_pn;

-- 3. A label that is a hash, not the part.
UPDATE ref_prices SET label = part_number
WHERE label ~ '^[0-9a-f]{8}$' AND part_number IS NOT NULL AND part_number <> '';
