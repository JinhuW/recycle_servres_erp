# Verdicts B (MCP bridged/wechat) - all CONFIRMED
B1 important 85e9bfa3: list_activity counts leak (bridgedOps.ts:118,123,125,131/133; bridge.ts:70; activity.ts:52,183,212,219). Token [ops:read, sellorder:read] {area:'so', areas:''} -> counts.acct etc. Fix: areas: areas || area, or filter counts to readable.
B2 important 85e9bfa3: r.get 300k cap (bridgeKit.ts:51-55; bridge.ts:27) breaks list_reddit_leads (bridgedLeads.ts:64-66; redditLeads.ts:148 no LIMIT); ~2171 leads x 400-1100 chars = 0.9-2.4M -> always throws. Fix {cap:false} + trim by size w/ complete:false, or filters.
B3 pre_existing: get_purchase_order exposes SO customers/sale prices to po:read token.
B4 important 85e9bfa3 (consent claim; field pre-existing): search_inventory/list_inventory_products return ebay links w/o leads:read (inventory.ts:328-330,1248-1253; bridged.ts:234,268; i18n.tsx:1658 consent says needs leads:read). Fix strip ebay w/o leads:read.
B5 nit 325fb127: wechat_refresh_day on wechat:read deliberate; consent text not updated.
B6 nit 325fb127: refresh status note lacks date.
B7 nit 85e9bfa3: to:'9999-12-31' -> Postgres error.
B8 pre_existing: list_activity date-only since UTC.
