-- What a sale cost us: shipping, processing, customs. A fee is a payment. One
-- recorded by hand is an RMB Flow entry of kind `fee`; one the Business Account
-- paid is a share of a bank payment, since a carrier bills several orders at
-- once.

ALTER TABLE accounting_entries
  ADD COLUMN fee_type TEXT CHECK (fee_type IN (
    'shipping', 'processing', 'marketplace', 'packing', 'customs', 'insurance', 'testing', 'other')),
  -- What an `other` fee is called.
  ADD COLUMN fee_name TEXT;

ALTER TABLE accounting_entries
  DROP CONSTRAINT accounting_entries_kind_check,
  ADD CONSTRAINT accounting_entries_kind_check
    CHECK (kind IN ('purchase', 'commission', 'sale', 'after_sales', 'fee', 'other')),
  DROP CONSTRAINT accounting_entries_sell_order_kind,
  ADD CONSTRAINT accounting_entries_sell_order_kind
    CHECK (sell_order_id IS NULL OR kind IN ('sale', 'fee')),
  ADD CONSTRAINT accounting_entries_fee_type
    CHECK ((kind = 'fee') = (fee_type IS NOT NULL)),
  ADD CONSTRAINT accounting_entries_fee_name
    CHECK (COALESCE(fee_type = 'other', FALSE) = (fee_name IS NOT NULL));

CREATE TABLE bank_payment_fees (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- RESTRICT: folding a payment into another has to move its fees.
  payment_id     UUID NOT NULL REFERENCES bank_payments(id) ON DELETE RESTRICT,
  sell_order_id  TEXT NOT NULL REFERENCES sell_orders(id) ON DELETE CASCADE,
  fee_type       TEXT NOT NULL CHECK (fee_type IN (
    'shipping', 'processing', 'marketplace', 'packing', 'customs', 'insurance', 'testing', 'other')),
  fee_name       TEXT,
  -- This order's share of the payment.
  amount_usd     NUMERIC(12,2) NOT NULL CHECK (amount_usd > 0),
  note           TEXT,
  created_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT bank_payment_fees_name CHECK ((fee_type = 'other') = (fee_name IS NOT NULL))
);

CREATE INDEX bank_payment_fees_payment_idx ON bank_payment_fees (payment_id);
CREATE INDEX bank_payment_fees_sell_order_idx ON bank_payment_fees (sell_order_id);
CREATE INDEX bank_payment_fees_created_by_idx ON bank_payment_fees (created_by);
