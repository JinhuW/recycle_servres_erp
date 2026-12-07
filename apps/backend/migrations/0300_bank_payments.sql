-- Payments (PAY-<n>) and their transactions (TX-<n>).
--
-- A transaction is one bank row, from Mercury or PayPal. A payment groups one
-- or more of them: a PayPal charge and the Mercury pull that funded it, or any
-- transactions a manager put together. Links to orders, notes, owners and
-- ignore state are kept on every transaction of a payment, as they were on
-- both legs of a pair. A payment's total counts only the transactions that
-- are not passthrough, so money seen twice on its way through counts once.
--
-- pair_id keeps its meaning: the two legs of the same money seen twice. A
-- pair always sits inside one payment, and its Mercury leg is passthrough
-- unless a manager says otherwise.

-- ─── Transaction numbers ────────────────────────────────────────────────────

CREATE SEQUENCE IF NOT EXISTS bank_transactions_txn_no_seq AS bigint;
ALTER TABLE bank_transactions ADD COLUMN IF NOT EXISTS txn_no bigint;
ALTER SEQUENCE bank_transactions_txn_no_seq OWNED BY bank_transactions.txn_no;

-- Materialized for the reason given in bank_transactions_number() below.
WITH n AS MATERIALIZED (
  SELECT id, nextval('bank_transactions_txn_no_seq') AS no
  FROM (SELECT id FROM bank_transactions ORDER BY posted_at, created_at, id) o
)
UPDATE bank_transactions bt
SET txn_no = n.no
FROM n
WHERE bt.id = n.id;

CREATE UNIQUE INDEX IF NOT EXISTS bank_transactions_txn_no_key ON bank_transactions (txn_no);

-- ─── Payments ───────────────────────────────────────────────────────────────

CREATE SEQUENCE IF NOT EXISTS bank_payments_payment_no_seq AS bigint;

CREATE TABLE IF NOT EXISTS bank_payments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_no  bigint NOT NULL DEFAULT nextval('bank_payments_payment_no_seq'),
  -- Set when this payment was folded into another. Kept so a PAY number
  -- someone copied still opens the payment its transactions went to.
  merged_into uuid REFERENCES bank_payments (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER SEQUENCE bank_payments_payment_no_seq OWNED BY bank_payments.payment_no;
CREATE UNIQUE INDEX IF NOT EXISTS bank_payments_payment_no_key ON bank_payments (payment_no);
CREATE INDEX IF NOT EXISTS bank_payments_merged_into_idx ON bank_payments (merged_into)
  WHERE merged_into IS NOT NULL;

ALTER TABLE bank_transactions
  ADD COLUMN IF NOT EXISTS payment_id uuid REFERENCES bank_payments (id) ON DELETE RESTRICT,
  -- NULL: the automatic rule decides. TRUE / FALSE: a manager decided.
  ADD COLUMN IF NOT EXISTS passthrough_manual boolean,
  -- Money that only passed through: the Mercury leg that funded a PayPal
  -- charge, and a transfer between our own accounts. A transfer that is
  -- linked to an order still counts, as the PayPal leg of a pair always did:
  -- /link refuses a payment that is transfer through and through, so a
  -- linked transfer is a pair's PayPal half the bank classed as a transfer.
  ADD COLUMN IF NOT EXISTS passthrough boolean GENERATED ALWAYS AS (
    COALESCE(
      passthrough_manual,
      (pair_id IS NOT NULL AND source = 'mercury')
        OR (category = 'transfer' AND order_id IS NULL AND sell_order_id IS NULL))
  ) STORED;

CREATE INDEX IF NOT EXISTS bank_transactions_payment_id_idx ON bank_transactions (payment_id);

-- Every existing row gets its payment: one per pair, one per lone row,
-- numbered by the payment's first posting.
WITH g AS MATERIALIZED (
  SELECT key, gen_random_uuid() AS payment_id,
         row_number() OVER (ORDER BY first_posted, first_created, key) AS no
  FROM (
    SELECT COALESCE(pair_id, id) AS key, MIN(posted_at) AS first_posted,
           MIN(created_at) AS first_created
    FROM bank_transactions
    WHERE payment_id IS NULL
    GROUP BY COALESCE(pair_id, id)
  ) k
),
ins AS (
  INSERT INTO bank_payments (id, payment_no)
  SELECT payment_id, no FROM g
)
UPDATE bank_transactions bt
SET payment_id = g.payment_id
FROM g
WHERE g.key = COALESCE(bt.pair_id, bt.id) AND bt.payment_id IS NULL;

SELECT setval('bank_payments_payment_no_seq',
              COALESCE((SELECT MAX(payment_no) FROM bank_payments), 0) + 1, false);

-- ─── New rows ───────────────────────────────────────────────────────────────
-- A statement-level trigger, not a column default: the sync re-upserts every
-- row in its window, and a default (or a row-level BEFORE trigger) runs before
-- ON CONFLICT is detected, so each sync would use up a number for every row it
-- only refreshed. This numbers and files only rows that have neither, oldest
-- posting first, before the inserting statement returns.
CREATE OR REPLACE FUNCTION bank_transactions_number() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Materialized so nextval runs once per row: as the inner side of a
  -- nested loop the planner may rescan a plain subquery, and every rescan
  -- would use up numbers.
  WITH n AS MATERIALIZED (
    SELECT id, nextval('bank_transactions_txn_no_seq') AS no
    FROM (SELECT id FROM bank_transactions WHERE txn_no IS NULL
          ORDER BY posted_at, created_at, id) o
  )
  UPDATE bank_transactions bt
  SET txn_no = n.no
  FROM n
  WHERE bt.id = n.id AND bt.txn_no IS NULL;

  WITH fresh AS MATERIALIZED (
    SELECT id, gen_random_uuid() AS pid, posted_at, created_at
    FROM bank_transactions WHERE payment_id IS NULL
  ),
  ins AS (
    INSERT INTO bank_payments (id)
    SELECT pid FROM fresh ORDER BY posted_at, created_at, id
  )
  UPDATE bank_transactions bt
  SET payment_id = f.pid
  FROM fresh f
  WHERE bt.id = f.id AND bt.payment_id IS NULL;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS bank_transactions_number ON bank_transactions;
CREATE TRIGGER bank_transactions_number
  AFTER INSERT ON bank_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION bank_transactions_number();

CREATE INDEX IF NOT EXISTS bank_transactions_unfiled_idx ON bank_transactions (id)
  WHERE txn_no IS NULL OR payment_id IS NULL;
