-- A buyer-catalog offer files its sender as a Customer (the sell side), so the
-- lead links to the record a sell order is made out to. A deleted customer
-- leaves the lead behind, unlinked.
ALTER TABLE web_submissions
  ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES customers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS web_submissions_customer_id_idx ON web_submissions (customer_id);

-- Offers find a returning buyer by email, case-insensitively.
CREATE INDEX IF NOT EXISTS customers_contact_email_lower_idx ON customers (lower(contact_email));
