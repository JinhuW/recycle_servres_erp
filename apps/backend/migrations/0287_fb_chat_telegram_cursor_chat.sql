-- The group the account cursor (user_last_message_id) and the threads'
-- telegram_topic_* columns belong to. Message and topic ids are per group, so
-- when the hub starts on another group both are reset. NULL until the hub
-- first runs; that run adopts its group without resetting anything.
ALTER TABLE fb_chat_telegram_state ADD COLUMN cursor_chat_id TEXT;
