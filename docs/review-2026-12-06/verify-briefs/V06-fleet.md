# Batch V06: fleet backend per-IP limit (RS-677 e3735960, RS-654 922bd9a0; on main)
Context: apps/backend/src/fleet/{ipUsage,claim,workers,proxyExit,proxies,hosts}.ts; migrations 0289_fb_ip_accounts.sql, 0213_fleet_proxies.sql. Limit = max_accounts_per_ip (fleet settings). fb_ip_accounts records which accounts used which exit IP; fb_ip_resets records "Mark reusable" resets.

## WF-1  apps/backend/src/fleet/ipUsage.ts:42-45, 95-100, 213-217; proxyExit.ts ~210/216; hosts.ts ~257
Claim: "Mark reusable" sets reset_at=NOW() and re-records nobody; the claim gate (ipWaitingSlots) counts only fb_ip_accounts rows with last_seen_at > reset_at, so the IP reads empty until the next proxy round (every 5 min) re-records the accounts still on it. In that window waiting slots on the IP become claimable, workers are sized and claim them (logins), then the round re-counts the old accounts -> IP above the limit. The dialog text says accounts "count again from the next health check".
Proposed fix: count accounts currently on the IP (open non-parked stints) in the gate, or re-record open stints right after reset.

## WF-3  apps/frontend/src/pages/desktop/fleet/proxyRules.ts:60-62; FleetProxies.tsx ~215, ~317 vs ipUsage.ts ~64-69, ~165-175
Claim: the Add to fleet / Change proxy dialogs disable every port whose IP has ip_used_up, but the server allows an account the IP already counts (usedUpFor `row.mine`) and excludes the moving account; ip_used_up counts that same account. So re-adding a removed account onto its own proxy, or moving to a sibling port on the same IP, is impossible from the UI while the server would allow it; manager pushed to another IP (location change for the account).
Proposed fix: per-account check / keep the port enabled for an already-counted account.

## WF-4  apps/backend/src/fleet/workers.ts:550-556; migrations/0213 ~25 (proxy_id ON DELETE SET NULL); proxies.ts ~260-266; ipUsage.ts ~100; claim.ts ~425-432
Claim: neither IP limit applies to a slot with proxy_id NULL but proxy_url set — e.g. parked slots of a removed proxy (DELETE only refuses while non-parked slots use it; FK SET NULL keeps the sealed URL). Unpark skips proxy_full and ip_used_up (`if (slot.proxy_id !== null)`), ipWaitingSlots requires proxy_id IS NOT NULL, so the account signs in through the old exit IP unchecked and is then recorded as an extra account on that IP.
Proposed fix: refuse unpark/claim of a slot with proxy_url but no proxy_id, or judge it by exitIpForStint(url).

## WF-5  apps/backend/src/fleet/claim.ts:341, 357, 392, 432; workers.ts ~308/~541/~591 (ENGINE_LOCK)
Claim: the claim's per-IP gate is an unlocked read under only a per-worker advisory lock; two concurrent claims by different workers for two uncounted slots on an IP one short of the limit both pass and both record -> over limit. Add/Unpark/Change proxy serialize on ENGINE_LOCK; claims don't.
Proposed fix: per-IP advisory lock then re-check before recording.

## WF-6  apps/backend/src/fleet/proxyExit.ts:210-216 vs claim.ts:429-432 (and facebookPool.ts ~787-789)
Claim: lock-order inversion: the proxy round upserts fb_ip_accounts (recordIpUse) then UPDATEs fb_worker_accounts stints; claim/Assign UPDATE the stint then upsert fb_ip_accounts. A port rotation during a claim of that account can deadlock (40P01) -> claim 500 or the round rolls back.
Proposed fix: same order everywhere (stints first).
