# Verdicts M (mcp sql)
M1 CONFIRMED pre_existing: memory builders list misses format/concat/replace/||/range_agg/JSON_ARRAY(query) (sql.ts:132-137); work_mem/temp_file_limit don't bound (0297:61-64,77-81). length(format('%1000000000s','')) ~1GB/col, no interrupt checks.
M2 CONFIRMED pre_existing: error message unbounded (sql.ts:481-488,553; server.ts:213,221; log.ts:114,124); postgres.js buffers whole; claim at sql.ts:18-20 + 1.512.1 changelog doesn't hold. Fix cap e.message in explain().
M3 CONFIRMED pre_existing: 0293 backfill stays (deliberately out of scope).
M4 CONFIRMED nit cb8abb6d: builder filter matches literals (sql.ts:132-137,153): ILIKE '%repeat%' refused.
M5 CONFIRMED nit 3fdd16eb: 0297:203,205 comments wrong for found lots; get_erp_schema returns col comments (sql.ts:507).
M6 CONFIRMED nit cb8abb6d: service clients can take bridged-only scopes -> empty tools/list.
