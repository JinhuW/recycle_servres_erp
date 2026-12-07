WT-1 fbChatTelegram.ts:877 account->bot mode switch: bot resumes old getUpdates offset, replays 24h backlog incl. account's own mirror posts -> queued as replies -> typed back to buyers. RS-673/660 medium
WT-2 fbChatTelegram.ts:232 bot offset not tied to bot identity; new bot (lower update ids) -> all replies discarded silently; dev copies prod offset (scrub misses fb_chat_telegram_state). RS-660 medium
WT-3 fbChatTelegram.ts:869 group change leaves tg_message_id dedupe/acks per old group -> replies dropped / wrong acks. RS-671 low
WT-4 TelegramSetup.tsx:31 mistyped api_id -> Number NaN -> JSON null -> server clears api_id -> hub silently leaves account (-> WT-1). RS-660 medium
