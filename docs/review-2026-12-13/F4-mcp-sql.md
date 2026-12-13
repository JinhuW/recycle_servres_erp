# F4 MCP erp:sql (6 candidates)
1. One query can still exhaust prod Postgres backend memory: UNBOUNDED_BUILDERS name list (sql.ts:132-139) misses format(), JSON_ARRAY(SELECT), range_agg, nested replace/||, CTE chain tenfold (planner pull-up, no interrupt checks). work_mem/temp_file_limit don't bound. 0297:16-21. pre-existing SQL-C; cb8abb6d partial.
2. Error messages bypass 1MB cap: 22P02 errors quote whole input; explain() passes through (sql.ts:481-487); logged twice (sql.ts:553, server.ts:213) + returned (server.ts:221); log.ts:114. pre-existing; cb8abb6d partial.
3. WM-5 half fixed: 0297:220 takes back crm/leads/ops only; 0293's finance/po/inventory backfill on narrow sellorder:read connectors stays. pre-existing 0293.
4. UNBOUNDED_BUILDERS matched against raw text incl. literals (sql.ts:153) -> WHERE body ILIKE '%repeat%' refused. cb8abb6d.
5. 0297 column comments (qty_purchased NULL means qty is what was bought) wrong for found lots (0297:204-205); 0301 adds no found_of comment. 3fdd16eb.
6. Service clients can still take 6 bridged-only scopes whose tools are now hidden (DesktopSettingsConnectors.tsx:56; oauth/server.ts:36; mcp/server.ts:182). cb8abb6d partial DE-6.
Sound: OAuth opt-in checks server-side all paths; no stale grant; 0297 grants expose no secret.
