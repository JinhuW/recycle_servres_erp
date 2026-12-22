-- What was invoiced when a sell order moved to Awaiting payment, and by when
-- it is due: the note used to carry both as free text, so the list could not
-- show what is owed or what is late.
ALTER TABLE sell_order_status_meta
  ADD COLUMN invoice_amount NUMERIC(14,2) CHECK (invoice_amount IS NULL OR invoice_amount >= 0),
  ADD COLUMN due_date DATE,
  ADD CONSTRAINT sell_order_status_meta_invoice_step
    CHECK ((invoice_amount IS NULL AND due_date IS NULL) OR status = 'Awaiting payment');
