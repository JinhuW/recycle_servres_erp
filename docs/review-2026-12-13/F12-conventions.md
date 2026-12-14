# F12 Conventions (8 candidates)
1. Migration 0297 numbered below head (0298, 0299 merged first) -> different run orders on dev vs prod/CI. apps/backend/AGENTS.md "Always add the next number; never edit a migration that's been deployed." 0297_mcp_reader_limits.sql:1. cb8abb6d. Nothing broke. Fix: future renumber; don't rename now.
2. Raw English in lot History "found" event: DesktopInventoryEdit.tsx:1124 `Found +${...} at $0...` rendered via summarizeEvent; apps/frontend/AGENTS.md "Translatable strings go through useT()... Don't ship raw English in JSX." 3fdd16eb.
3. Found-stock insert names product_no; apps/backend/AGENTS.md says only transfer clone names `#`. inventory.ts:1784. 3fdd16eb. Fix: doc update.
4. Dev env bar uses --warn-loud (reserved for .toast.warn) desktop.css:42; line-height 1.2; px literals. DESIGN.md. 346d221a.
5. Payment drawer CSS off-grid spacing (gap:14px, padding 8px 10px) desktop.css:3492/3497. DESIGN.md 4px grid. 097e4c9d.
6. Found-stock dialogs off-scale font sizes (13.5, 12, 10), inline layout, fixed shellStyle: DesktopSellOrders.tsx:2642,2637,2641,2650,2661,988; DesktopInventoryEdit.tsx:1165-1176; DesktopEditOrder.tsx:1588; DesktopPayments.tsx:1609,1611 fontSize 12.5. DESIGN.md. 3fdd16eb/097e4c9d.
7. RS-706 ticket pr: empty (docs/tickets/RS-706...:10); RS-711 lacks #1375/1.514.1; INDEX.md:8 RS-715 shipped '—'. root AGENTS.md close ticket rule. 1ed6ebf0.
8. FEATURES.md:5741 focus ring cites v1.510.0, should be v1.511.2. root AGENTS.md cite new version. 445e1ae1.
Clean: version/CHANGELOG headers, zh i18n keys complete, no new env vars, no ticket refs in comments.
