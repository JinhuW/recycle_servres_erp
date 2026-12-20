-- Costs and prices on Inventory > Stock become an access of their own. Whoever
-- holds Stock saw them until now, so they keep them.
INSERT INTO role_access (role_id, access)
SELECT role_id, 'inventory_costs.view' FROM role_access WHERE access = 'inventory.view'
ON CONFLICT DO NOTHING;

INSERT INTO member_access (user_id, access, granted_by, granted_at)
SELECT user_id, 'inventory_costs.view', granted_by, granted_at FROM member_access WHERE access = 'inventory.view'
ON CONFLICT DO NOTHING;

