-- A website form with its hidden field filled is kept as spam rather than
-- dropped, so a customer whose browser autofilled the field can be found.
-- What the field held tells the two apart: a bot's link, or the customer's
-- own site.
ALTER TABLE web_submissions ADD COLUMN honeypot TEXT;
