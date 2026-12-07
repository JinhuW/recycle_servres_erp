WF-1 ipUsage.ts:96 Mark reusable resets count -> claim gate sees IP empty until next round; waiting slots claimed -> over limit. RS-677 medium
WF-2 fleetRows.ts:119 parked slot (worker_id NULL) -> worker reads Healthy up to 15 min; pool Healthy filter too. pre-existing/RS-674 high
WF-3 proxyRules.ts:62 UI disables used-up port even for already-counted account / same-IP move (server allows). RS-677 medium
WF-4 workers.ts:550 slot with proxy_id NULL (removed proxy) skips both IP limits on unpark and claim. RS-654/677 medium
WF-5 claim.ts:357 per-IP gate unlocked read -> concurrent claims exceed limit. RS-677 low
WF-6 proxyExit.ts:210 lock order inversion round vs claim -> deadlock 40P01. RS-677 low
