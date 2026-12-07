# Batch V05: conventions / docs rules
Rules: root AGENTS.md (Tickets, changelog & features; Contracts; Style), apps/backend/AGENTS.md, apps/frontend/AGENTS.md (in the export). Verify each rule text exists as quoted and the violation is real at origin/dev.

## CV-1  docs/FEATURES.md:50
Claim: unreleased commit cc676439 (RS-685 v1.511.0) changed the RS-686 bullet's version from v1.509.0 to v1.511.0, but RS-686 shipped in 1.509.0 (CHANGELOG [1.509.0], ticket version 1.509.0, FEATURES.md ~2591 still says v1.509.0). Check with `git -C /Users/jinhu/Projects/RecycleServers/recycle_servres_erp show cc676439 -- docs/FEATURES.md`.
## CV-4  apps/backend/migrations/0292_ref_prices_ebay_price.sql:20-26 vs docs/DATABASE.md
Claim: 0292 creates secrets table ebay_app_keys (client_secret_enc) but DATABASE.md has no section for it (only ref_prices columns were documented); apps/backend/AGENTS.md: "docs/DATABASE.md describes every table and column. A migration that adds, drops or changes a table updates that table's section, and the As of line, in the same PR."
## CV-6  docs/tickets/RS-684-*.md:5,10-11 (and RS-676)
Claim: RS-684 shipped in v1.507.0 (CHANGELOG) but the ticket is still status in-progress with empty pr/version; RS-676 (v1.502.2) still in-review. Root AGENTS.md step 4: "Close the ticket — scripts/ticket.sh status RS-nnn done, and fill its pr: and version: fields."
## CV-7  apps/frontend/src/ShopApp.tsx ~381-392, ~436-452 vs apps/frontend/AGENTS.md
Claim: the public catalog's filter Sheet and PhotoViewer are hand-built role=dialog aria-modal layers with their own keydown listeners and overlay onClick close: no focus trap, Escape bypasses the shared stack, no pressed-inside guard. apps/frontend/AGENTS.md: "Dialogs use components/Modal.tsx. Escape is a stack (lib/escapeStack.ts)..."
## CV-8  apps/backend/src/routes/tracker.ts:119-126, 136 vs trackers/reddit/src/api.ts ~190, ~464-486
Claim: two tracker contract changes were split across separate PRs (RS-631: tracker endpoints in #1295 1802c392, ERP allowlist in #1301 cd8b40be; RS-630: tracker settings in #1290 c7b5c11a, ERP allowlist in #1293 b3d017e3). Root AGENTS.md Contracts: "Make those in one PR: the tracker, the ERP route's allowlist, the frontend client, and the ticket." Process violation; both halves are merged now. Judge whether this is a real, still-relevant violation (nit) or moot.
