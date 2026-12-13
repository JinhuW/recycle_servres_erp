# F6 Fleet (6 candidates)
1. Unpark releases orphaned slot if proxy deleted concurrently: plain read (workers.ts:545-547), FOR UPDATE returns no row (:558), proxy ? ... : null fallthrough skips limits (:559,:561). proxy DELETE no ENGINE_LOCK (proxies.ts:265/273). pre-existing; 0fc94e2f guard leaves it open. Fix: if (!proxy) conflict.
2. NULL-safe exhausted test (proxyExit.ts:113 COALESCE(... ,FALSE)) drops exhausted rule for unlisted slots -> unlisted slot on burned IP's port claimable (was waiting before). proxyMarks.ts:71-72; ipUsage.ts:156-159. 0fc94e2f.
3. One unreadable unlisted proxy_url breaks every claim and every /desired: ipWaitingSlots unseals every NULL-proxy_id slot w/o try/catch (ipUsage.ts:150-153), incl parked/non-fleet; called in claim.ts:350, hosts.ts:255. 0fc94e2f. Fleet stall.
4. Assign records fb_ip_accounts row (facebookPool.ts:717) before unseal steps that can throw (:724,743,745,749); cleanup only on write.error (:753-755); timeout UNREACHABLE deletes though PUT may have landed. 0fc94e2f.
5. Failed Assign leaves a reset account counting on IP again (upsert bumps last_seen_at, rollback only deletes inserted). ipUsage.ts:123-125; facebookPool.ts:755. 0fc94e2f.
6. Healthy chip counts rows; filter lists distinct accounts (FacebookAccountPool.tsx:163,248,297). 0fc94e2f. UI.
Sound: lock scope, lock order, round vs claim, counting consistent, frontend rule.
