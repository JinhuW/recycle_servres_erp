-- How the hub last ran in its group: 'user' (the account) or 'bot'. Only the
-- account reads user_last_message_id, so while the bot runs it stands still,
-- and an account that comes back would read the bot's posts since as member
-- replies: a change of mode starts the account cursor over. NULL until the hub
-- first runs after this column lands; that run adopts its mode without a reset.
ALTER TABLE fb_chat_telegram_state ADD COLUMN cursor_mode TEXT;
