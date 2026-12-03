# One Telegram session in two Railway environments: Telegram ends it for both

**2026-11-29, ERP v1.489.0.**

## Symptom

No Facebook chat and no website lead alert reached Telegram from 2026-11-22
23:55 UTC. Both `production` and `dev` logged, every 30 minutes,

```
fb chat telegram session failed  error="406: AUTH_KEY_DUPLICATED (caused by InvokeWithLayer)"
```

while Leads ▸ Facebook ▸ Settings, `/api/fb-chat/push/status` and
`/api/health` all kept saying the hub was fine.

## Cause

The same `FB_CHAT_TELEGRAM_SESSION` string was set on both environments' backend
service. An MTProto auth key may be connected from one place at a time; the
second connection gets `AUTH_KEY_DUPLICATED`, and Telegram then revokes the key
for good. The only exclusion the hub had was a Postgres advisory lock
(`fb-chat-telegram-session`), which is per database, and prod and dev have a
database each. The `FLEET_ROLE=mirror` gate that once kept the second ERP out
was removed on purpose (RS-578), because that variable says where the fleet
runs, not which ERP is the chat hub.

Three things made it worse:

- **No retry can fix a revoked key**, but the loop treated every failure alike
  and tried again on a 1, 5, 30 minute backoff for ever.
- **Each try leaked a client.** `connectUserClient` built a GramJS client with
  `autoReconnect: true` and, when `connect()` threw, left it alive. The caller
  could only disconnect a client it had been handed.
- **"Connected" meant "the variables are present."** No status read the
  connection.

## Fix

- `services/fbChatTelegramGuard.ts`: the hub does not start when Railway names
  the environment anything but `production`, or when the database carries
  `env_marker` (the table only the prod→dev sync creates).
  `FB_CHAT_TELEGRAM_ALLOW_NONPROD=1` lifts it, for a test ERP with a Telegram
  account and group of its own.
- A failed connect destroys its client. `terminalTelegramAuthError`
  (`lib/telegramUser.ts`) names the errors that end a session; on one, the loop
  stops, records `session_state = 'dead'` with the session's fingerprint in
  `fb_chat_telegram_state`, and does not try that session again, across
  restarts either.
- The state is shown on Settings, in `/push/status` (`telegramState`) and in
  `/api/health` (`providers.fbChatTelegram`, `fbChatTelegramDeadForSec`), and
  the uptime cron alerts on a dead one.

## Recovering

A revoked session cannot be revived. Create a new one with
`apps/backend/scripts/telegram-session.ts` (a phone login as the hub's
account), set it on **one** environment, and end the dead session under
Telegram ▸ Settings ▸ Devices. Read `docs/agents/erp-ops.md`, "Facebook chat
hub on Telegram", first: replies typed in topics while the hub was down are
still after its cursor, and are sent to buyers when it reconnects.

## Pitfalls

- `railway logs` covers the current deployment only. A session that died
  before the last deploy shows as one failure per backoff step since that
  deploy, not as the moment it died; `--since` does not reach further back.
- At connect time the error is GramJS's `RPCError` (`errorMessage`, `code`
  406). Inside a pass `userAccountCaller` has rewrapped it as a `TelegramError`
  whose `message` is the name. A classifier has to read both.
- `tg.disconnect()` does not stop GramJS reconnecting; `tg.destroy()` does.
