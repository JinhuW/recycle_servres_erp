-- 0293 gave finance:read, po:read and inventory:read to every code-flow client
-- that held sellorder:read, on the same mistaken rule 0297 undid for 0295's
-- three: it was meant only for connectors that registered without naming
-- scopes and so got every scope of the day (no manager made them, and they
-- hold the whole pre-0293 default set). Take the three back from the others,
-- a connector a manager minted narrow or one that asked for a narrow set.
-- Only clients made before 0293 ran: none of them could hold these scopes any
-- other way, while one made since may have been given them on purpose.
-- Running it again changes nothing.
UPDATE oauth_clients
   SET scopes = ARRAY(
         SELECT s FROM unnest(scopes) WITH ORDINALITY AS u(s, i)
          WHERE s <> ALL (ARRAY['finance:read', 'po:read', 'inventory:read'])
          ORDER BY i)
 WHERE 'authorization_code' = ANY(grant_types)
   AND scopes && ARRAY['finance:read', 'po:read', 'inventory:read']
   AND created_at < (SELECT applied_at FROM schema_migrations
                      WHERE filename = '0293_oauth_erp_read_scopes.sql')
   AND NOT (created_by IS NULL
            AND ARRAY['market:read', 'market:write', 'sellorder:read',
                      'sellorder:write', 'wechat:read'] <@ scopes);
