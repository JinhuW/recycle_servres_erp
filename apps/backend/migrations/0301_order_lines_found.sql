-- Found stock: units on the shelf the lot didn't know about, usually a PO
-- box undercounted at review. They sit in a sibling lot of the same product
-- at unit_cost 0, so the PO's paid total and the purchaser's commission stay
-- what they were; found_of names the lot they were found against.

ALTER TABLE order_lines
  ADD COLUMN found_of   uuid REFERENCES order_lines(id) ON DELETE CASCADE,
  ADD COLUMN found_note text;

CREATE INDEX order_lines_found_of_idx ON order_lines (found_of) WHERE found_of IS NOT NULL;
