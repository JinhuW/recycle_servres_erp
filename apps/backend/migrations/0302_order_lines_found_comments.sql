-- 0297's comments say every lot's units were bought; a found lot's were not.
-- get_erp_schema returns these, so erp_sql_query reads them as the rule.
COMMENT ON COLUMN order_lines.qty IS
  'Units of this lot still in stock, except on a Sold lot, which keeps the size of its last sale. A partial sale lowers it. Count stock as SUM(qty) WHERE status <> ''Sold''; what was bought is COALESCE(qty_purchased, qty) over lots WHERE found_of IS NULL.';
COMMENT ON COLUMN order_lines.qty_purchased IS
  'Units bought, set the first time a sale or transfer splits part of the lot off qty. NULL means qty is still what was bought. The PO shows and costs COALESCE(qty_purchased, qty), which a sale never changes. On a found lot (found_of set) it counts units found, not bought: leave found lots out of purchase figures.';
COMMENT ON COLUMN order_lines.found_of IS
  'Set on a found lot: units found on the shelf beyond the lot named here, added at unit_cost 0. They are stock and can be sold, but the PO never bought them, so purchase quantity, goods total and commission leave them out.';
COMMENT ON COLUMN order_lines.found_note IS
  'Why the units of a found lot were added, as the manager wrote it.';
