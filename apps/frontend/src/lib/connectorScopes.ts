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
