// i18n key per OAuth scope, shared by the consent page and Settings ▸
// Connectors. Each key has a `…Detail` twin saying what the scope opens. An
// unrecognised scope falls back to its raw id rather than rendering blank.
export const SCOPE_LABEL_KEYS: Record<string, string> = {
  'market:read': 'connectorsScopeMarketRead',
  'market:write': 'connectorsScopeMarketWrite',
  'sellorder:read': 'connectorsScopeSellOrderRead',
  'sellorder:write': 'connectorsScopeSellOrderWrite',
  'wechat:read': 'connectorsScopeWechatRead',
  'wechat:write': 'connectorsScopeWechatWrite',
  'finance:read': 'connectorsScopeFinanceRead',
  'po:read': 'connectorsScopePoRead',
  'inventory:read': 'connectorsScopeInventoryRead',
  'crm:read': 'connectorsScopeCrmRead',
  'leads:read': 'connectorsScopeLeadsRead',
  'ops:read': 'connectorsScopeOpsRead',
  'erp:sql': 'connectorsScopeErpSql',
  'fleet:read': 'connectorsScopeFleetRead',
  'pool:write': 'connectorsScopePoolWrite',
  'fbchat:write': 'connectorsScopeFbChatWrite',
};

// Requested scopes that start unticked on the consent page: the user has to
// choose them. erp:sql lets the app run its own SQL over the database, so it
// is never granted by just clicking Approve. The backend grants one only when
// the consent POST's optIn names it as well (OPT_IN_SCOPES in
// apps/backend/src/oauth/server.ts).
export const OPT_IN_SCOPES: readonly string[] = ['erp:sql'];

// The consent POST: optIn only when an opt-in box is ticked.
export function consentBody(req: string, granted: string[]): { req: string; scopes: string[]; optIn?: string[] } {
  const optIn = granted.filter(s => OPT_IN_SCOPES.includes(s));
  return optIn.length > 0 ? { req, scopes: granted, optIn } : { req, scopes: granted };
}
