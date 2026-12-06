-- finance:read, po:read, inventory:read: the dashboard, books, purchase orders
-- and inventory through MCP. Manager only: restrictScopesToRole drops them from
-- anyone else's grant.
--
-- Same reasoning as 0259: a connector that registered without naming scopes
-- was given every DCR scope of the day, and those clients hold sellorder:read.
-- Give them the new ones too, so a reconnect can grant them without
-- registering again. Service clients are left as their manager minted them.
UPDATE oauth_clients
   SET scopes = scopes || ARRAY(
         SELECT s FROM unnest(ARRAY['finance:read', 'po:read', 'inventory:read']) AS s
          WHERE NOT (s = ANY(oauth_clients.scopes)))
 WHERE 'sellorder:read' = ANY(scopes)
   AND 'authorization_code' = ANY(grant_types)
   AND NOT (ARRAY['finance:read', 'po:read', 'inventory:read'] <@ scopes);
