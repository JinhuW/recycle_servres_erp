# F11 Actions / CSS / dev bar / fb-chat (6 candidates, low severity)
1. Bot takeover while another instance still runs the account session -> account's mirror posts (not is_bot, dated after notBefore) queued as replies -> buyer's words typed back. fbChatTelegram.ts:405,407; settings TTL 15s (fbChatTelegramSettings.ts:16); USER_RETRY_MS 15s (:71). 2dbe471d partial WT-1.
2. Migration 0298:33 drops old unique constraint same release -> old instance ON CONFLICT (thread_id, tg_message_id) -> 42P10 during deploy overlap -> pollUpdates throws every 2s. Replies only delayed. backend rule: drop schema one release later. 2dbe471d.
3. Dev bar (z 10000 fixed) covers top-anchored fixed UI not shifted: drawers top:0 (actions.css:53, accounting.css:132-134), toasts, layout switch, focus mode 100dvh. desktop.css:35. 346d221a. dev only.
4. Saving edit from Archive also puts archived card on board (patch(next) unconditional, DesktopActions.tsx:158-159; actions.ts:129). pre-existing in handler 53a065ef edited.
5. Moving off-board card doesn't stamp touched() -> older poll overwrites reload (DesktopActions.tsx:87,54; actions.ts:170). 2c9ac5aa.
6. Uptime check since_slot drift ±1s near 5-min boundary -> alert skipped a day (check.sh:82-83). 2dbe471d partial WX-5. <1%.
