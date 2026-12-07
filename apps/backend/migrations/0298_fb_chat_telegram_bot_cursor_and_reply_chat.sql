-- The bot's getUpdates offset stands still while the hub runs as an account
-- or in another group, and Telegram keeps a bot's updates for a day: a bot
-- that came back would read that day of the group, the account's own mirror
-- posts included, as replies to type to buyers. So when the hub enters bot
-- mode from another mode or group, the bot first places its cursor at the
-- newest update without handling anything (bot_cursor_placed = FALSE until
-- then), and drops any update dated before bot_mode_since.
--
-- A hub already running as the bot keeps its cursor: placing it again here
-- would drop the replies typed while the new release starts.
ALTER TABLE fb_chat_telegram_state
  ADD COLUMN bot_cursor_placed BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN bot_mode_since TIMESTAMPTZ;

-- Telegram message ids are per group, so a reply's id names a message only
-- together with its group. Rows from before this column are taken to be in
-- the group the hub runs in now (the only group a reply cursor knows); they
-- were unique per (thread, message id), so they stay unique with one group
-- added. With no group recorded yet their group is unknown: they stay NULL,
-- never match a new reply, and are not acknowledged in some group they may
-- not be in.
ALTER TABLE fb_chat_messages ADD COLUMN tg_chat_id TEXT;

UPDATE fb_chat_messages
   SET tg_chat_id = (SELECT cursor_chat_id FROM fb_chat_telegram_state)
 WHERE tg_message_id IS NOT NULL;

UPDATE fb_chat_messages SET acked_at = NOW()
 WHERE tg_message_id IS NOT NULL AND tg_chat_id IS NULL AND acked_at IS NULL;

ALTER TABLE fb_chat_messages
  ADD CONSTRAINT fb_chat_messages_thread_id_tg_chat_id_tg_message_id_key UNIQUE (thread_id, tg_chat_id, tg_message_id);
ALTER TABLE fb_chat_messages DROP CONSTRAINT fb_chat_messages_thread_id_tg_message_id_key;
