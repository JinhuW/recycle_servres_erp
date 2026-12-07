DE-1 bridgedOps.ts:69 ops:read list_activity area acct/po returns amounts; get_home_summary money; crm:read get_supplier spend -> finance/po data without finance:read/po:read. RS-685 v1.511 medium  (related WM-1 for v1.508 tools)
DE-2 oauth/server.ts:393 (=DC-4) erp:sql opt-in client-only; stale PWA consent page pre-ticks. RS-685 low
DE-3 bridge.ts:31 segment accepts '..' -> dot-segment normalization to other paths; all 404 today (latent). pre-existing low
DE-4 bridgedOps.ts:91 list_activity since unchecked -> ::timestamptz 500. RS-685 medium
DE-5 bridge.ts:70 bridged reads not attributable to connector (no clientId/tool audit line). pre-existing/widened low
DE-6 server.ts:175 service-client tokens list bridged tools that always fail; service-client form offers crm/leads/ops scopes. pre-existing/extended medium
