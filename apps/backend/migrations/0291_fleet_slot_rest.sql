-- 0291: a newly added fleet account rests until this instant before any
-- worker may claim it. Slots from before this have none.

ALTER TABLE fleet_slots ADD COLUMN rest_until TIMESTAMPTZ;
