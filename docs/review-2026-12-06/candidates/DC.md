DC-1 checks.ts:87 (=DB-1) review mode vs checks route basis; Apply deletes stock. RS-688 high
DC-2 patch.ts:683 (=DB-2) sold-out guard misses single-sale sellout. RS-688 high
DC-3 patch.ts:684 (=DB-3) deploy skew stale pages. RS-688 low
DC-4 oauth/server.ts:393 erp:sql opt-in only client-side; old cached Authorize page (PWA SW) pre-ticks all scopes; DCR_SCOPES includes erp:sql; server grants all parked if body lacks scopes. RS-685 medium
DC-5 patch.ts:789 (=DB-4) qty_purchased -> 0 CHECK violation; also PATCH /api/inventory/:id same arithmetic. pre-existing medium
