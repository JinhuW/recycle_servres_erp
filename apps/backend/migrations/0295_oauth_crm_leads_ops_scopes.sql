-- crm:read, leads:read, ops:read: customers, suppliers, after-sales, leads,
-- chats, actions and the activity log through MCP. Manager only, like 0293.
--
-- Same reasoning as 0259 and 0293: connectors that registered with every DCR
-- scope get the new ones, so a reconnect can grant them. erp:sql is left out on
-- purpose: raw SQL is opt-in, so a connector has to ask for it by registering
-- again. Service clients are left as their manager minted them.
UPDATE oauth_clients
   SET scopes = scopes || ARRAY(
         SELECT s FROM unnest(ARRAY['crm:read', 'leads:read', 'ops:read']) AS s
          WHERE NOT (s = ANY(oauth_clients.scopes)))
 WHERE 'sellorder:read' = ANY(scopes)
   AND 'authorization_code' = ANY(grant_types)
   AND NOT (ARRAY['crm:read', 'leads:read', 'ops:read'] <@ scopes);
