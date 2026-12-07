SW1-1 sql.ts:58 erp_sql description/schema lack qty semantics (qty = stock; qty_purchased; Sold keeps last sale size) -> agents' SUM(qty) disagree with get_purchase_order. RS-685+688 medium
SW1-2 0296:174 mcp_reader_grants hard-codes tables/columns RS-586 will drop -> function fails 42P01 after drop -> dev grants never restored silently. RS-685 medium
SW1-3 bridgedCrm.ts:54 list_suppliers counts description wrong (filtered by q/status). RS-685 high
SW1-4 CHANGELOG.md:28 claims honeypot left out of MCP results but tools return it. RS-685 high
