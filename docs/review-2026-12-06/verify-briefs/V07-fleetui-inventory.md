# Batch V07: fleet UI / facebook tracker image / inventory Data
## WF-2  apps/frontend/src/pages/desktop/fleet/fleetRows.ts:116-119, 208-209, 299-301; apps/backend/src/fleet/workers.ts ~521-523 (park); FacebookAccountPool.tsx ~160-163
Claim: when a manager parks a slot, the park route sets fleet_slots.worker_id = NULL; slotOf then finds the slot by account_no, `holds` is false, so `!(holds && slot.parked)` never fires and the worker (heartbeat still live/stale for up to 15 min) reads Healthy on the Fleet tab and its account appears in the Account pool's Healthy filter. fleetRows.test.ts fixture keeps worker_id on the parked slot. Claimed pre-existing logic rewritten by RS-674 (88878e7c), which added healthyAccountNos so the pool shows it too.
Proposed fix: treat as parked when slot.parked && (holds || slot.worker_id === null).

## WP-1  trackers/facebook/scripts/deploy.sh:366-368, 411-414; scripts/build-monitor-image.sh ~29-32; deploy/docker-compose.worker.yml ~24-26 vs deploy/Dockerfile.worker ~99-100
Claim: the facebook-tracker v0.18.2 (RS-683) Playwright driver patch runs only in deploy/Dockerfile.worker (the ghcr fleet image). The documented deploy (scripts/deploy.sh), build-monitor-image.sh and docker-compose.worker.yml build aimm-recycle images from the vendored monitor's own Dockerfile with no patch, yet tag/report 0.18.2; deploy.sh in fleet mode runs `rsc fleet release` which recreates workers (Facebook logins) onto the unpatched image. Whether any production workers are still built this way (vs the ERP fleet agent using ghcr images) is uncertain — check trackers/facebook/AGENTS.md, README and docs/agents/erp-ops.md / HOSTS.md for which path production uses.
Proposed fix: run the patch in every worker image build, or make deploy.sh refuse/warn.

## WP-2  apps/frontend/src/pages/desktop/FacebookAccountPool.tsx:247 vs fleet/FleetHosts.tsx ~56-65, fleetRows.ts ~160-166, ~239-242, ~299-301
Claim: Account pool's Healthy chip counts healthy rows with a pool account number (drops no===null), the Fleet header counts all healthy rows; a coordinator worker whose login isn't a pool account makes them differ, though RS-674 requires them equal.

## WI-1  apps/backend/src/routes/inventory.ts:688 (uses at ~690-692, ~726, ~752-753, ~782)
Claim: Inventory ▸ Data age = `CURRENT_DATE - o.created_at::date`, evaluated in the DB session TimeZone (UTC; db.ts sets only timeouts) instead of the Denver business day (REPORTING_TZ; suppliers.ts ~188, home.ts ~86 use `(NOW() AT TIME ZONE REPORTING_TZ)::date`). POs created/viewed in the Denver evening are off by one day, crossing 30/60/90/180 bucket edges and the age filter.

## WI-2  apps/frontend/src/pages/desktop/DesktopInventoryData.tsx:43, 93-96, 235; backend warehouses.ts ~191; inventory.ts ~699
Claim: the Warehouse dropdown lists only active warehouses, but the breakdown includes archived ones and the row is clickable as a filter -> filters.warehouse set to an id with no <option>; the select shows 'All' while data is filtered; choosing 'All' fires no change; only Reset clears it (and resets every other filter). Same for disabled categories.

## CV-2  apps/backend/src/routes/inventory.ts:694-705 vs apps/backend/src/lib/sellCommitment.ts ~96-105 (committedQtySql) and apps/backend/AGENTS.md
Claim: the Data endpoint hand-rolls the "units held by committed sell orders" subquery, which apps/backend/AGENTS.md forbids ("'How much of this line is free' has one implementation: committedQtySql / committedClaimsByLine ... Don't hand-roll the SUM(sol.qty) subquery again"). Its copy also omits the eBay-listing part committedQtySql adds. Decide: is the omission a correctness bug for "cost of stock on hand" (units physically on hand that are listed on eBay — should they count as on hand?), or only a rule violation? Read the RS-665 ticket and FEATURES.md Data section for the intended definition.
