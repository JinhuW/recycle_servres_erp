-- wechat:read: the WeChat market report through MCP (Claude, ChatGPT). Manager
-- only, like the page: restrictScopesToRole drops it from anyone else's grant.
--
-- A connector that registered without naming scopes was given every DCR scope
-- of the day. Those clients hold sellorder:read; give them wechat:read too, so
-- a reconnect can grant it without registering again. Service clients
-- (client_credentials) are left as their manager minted them.
UPDATE oauth_clients
   SET scopes = array_append(scopes, 'wechat:read')
 WHERE 'sellorder:read' = ANY(scopes)
   AND NOT ('wechat:read' = ANY(scopes))
   AND 'authorization_code' = ANY(grant_types);
