-- llm_max_tokens caps each verdict's output. Without a cap OpenRouter reserves
-- the model's whole output budget per call and refuses with 402 on a low
-- balance, although a verdict needs a few hundred tokens. 4096 is what the
-- Anthropic path already sent.
--
-- llm_credit_alert_usd is the OpenRouter balance, in dollars, under which the
-- watch pages ops; 0 turns the check off. Both are set from the ERP.
INSERT INTO settings (key, value) VALUES
  ('llm_max_tokens', to_jsonb(4096)),
  ('llm_credit_alert_usd', to_jsonb(5))
ON CONFLICT (key) DO NOTHING;
