-- The eBay developer app the ERP connects through (Settings ▸ eBay), moved
-- here from the EBAY_CLIENT_ID / EBAY_CLIENT_SECRET / EBAY_RU_NAME / EBAY_ENV
-- variables. One ERP uses one keyset, so one row. The Cert ID is sealed with
-- lib/sealed.ts under a key derived from EBAY_KEY (ebayAppKey);
-- client_secret_last4 is all the page ever shows of it.

CREATE TABLE ebay_app_credentials (
  id                  SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- Sandbox and production are separate keysets on separate hosts. Stored,
  -- never guessed: a typo must not select the sandbox.
  environment         TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  client_id           TEXT NOT NULL,
  client_secret_enc   TEXT NOT NULL,
  client_secret_last4 TEXT NOT NULL,
  -- The RuName (eBay redirect URL name), the redirect_uri of every grant.
  ru_name             TEXT NOT NULL,
  updated_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX ebay_app_credentials_updated_by_idx ON ebay_app_credentials(updated_by);
