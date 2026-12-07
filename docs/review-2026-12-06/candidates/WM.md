WM-1 bridged.ts:208 scope leak: inventory:read get_inventory_item returns sell orders (customer, price) + ebay listings; finance:read get_accounting_for_record kind sell_order/after_sales; consent says otherwise. RS-685 v1.508 medium
WM-2 sellOrders.ts:200 list_sell_orders from/to use session TZ (UTC) not Denver. RS-679 medium
WM-3 bridged.ts:247 list_transfer_orders defaults to Pending only but claims COMPLETE list. RS-685 v1.508 high
WM-4 bridged.ts:236 get_part_history capped 200 silently; list_inventory_products 200 groups; list_inbound_packages unpaged all packages. RS-685 v1.508 medium
WM-5 0293:9 backfill widens manager-minted narrow connectors (no created_by IS NULL); 0295 repeats. RS-685 low
