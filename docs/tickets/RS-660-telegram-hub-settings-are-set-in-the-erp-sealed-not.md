---
id: RS-660
title: Telegram hub settings are set in the ERP, sealed, not in env vars
type: story
status: done
priority: P2
created: 2026-11-29
reporter: owner
branch: feat/telegram-settings-in-erp
pr: 1297
version: 1.492.0
related: [RS-628]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

FB-1's root cause was a secret copied between Railway environments. The repo
rule is that secrets are set in the ERP and sealed in the database
(AGENTS.md, "Secrets and configuration"). The AI provider keys (PR 1246/1255)
are the model.

## Acceptance criteria

- [x] `FB_CHAT_TELEGRAM_SESSION`, `_API_ID`, `_API_HASH`, `_CHAT_ID`,
      `_BOT_TOKEN`, `_USER_IDS` and `WEB_LEAD_TELEGRAM_CHAT_ID` are stored in
      `fb_chat_telegram_settings`; secrets sealed in `*_enc` columns.
- [x] Leads ▸ Facebook ▸ Settings ▸ Telegram edits them; secrets show only
      their last four characters and are never returned.
- [x] A saved change applies within 15 seconds with no restart.
- [x] The env values are imported once per database, before any loop starts,
      and never on a non-production copy.
- [x] `scrub.sql` resets the row; `tests/sync-scrub.test.ts` covers it.
- [x] "Send a test message" reports the result for the group and the lead chat.

## Out of scope

Signing in with a phone code from the browser. Removing the env fields from
`types.ts`/`env.ts` (the release after this one).

## Notes

Plan: docs/review-2026-11-29/plans/WP1-telegram-hub.md (lane L1, PR 2).
Migration 0262. A pasted session is not tested by signing in (that is a
second sign-in as the account); the hub connects it once and the card shows
the result. A pasted bot token is checked with `getMe` before it is stored.

Owner steps after the release reaches main: open Leads ▸ Facebook ▸ Settings ▸
Telegram on prod, check the group id and the session's last four, press
**Send a test message**, then delete the seven old variables from the prod
backend on Railway. Keep the session string in a password manager until then.
