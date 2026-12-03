---
id: RS-628
title: Telegram hub must not share its session or lose it silently
type: bug
status: done
priority: P1
created: 2026-11-29
reporter: owner
branch: fix/telegram-hub-session
pr: 1289
version: 1.489.16
related: [RS-578, RS-430]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

The review (docs/review-2026-11-29, findings FB-1, FB-2, FB-3, FB-4, FB-8,
RW-1, RW-2, RW-3, RW-6) found that prod and dev signed in with the same
Telegram account session. Telegram revoked it (AUTH_KEY_DUPLICATED) on
2026-11-22 23:55 UTC. The hub retried the dead session every 30 minutes,
leaked a client per retry, and every status endpoint kept saying "Connected".

## Acceptance criteria

- [x] The hub does not start on a Railway environment other than `production`,
      or on a database that carries `env_marker`, unless
      `FB_CHAT_TELEGRAM_ALLOW_NONPROD=1`.
- [x] A client whose connect, authorization check, dialog read or group lookup
      fails is destroyed.
- [x] A terminal auth error stops the loop: one error line, no further
      connection attempts with that session, across restarts too.
- [x] `GET /api/fb-chat/telegram`, `/push/status` and `/api/health` report the
      real state; Settings shows it.
- [x] A dead session notifies managers once and alerts ERP · Uptime.
- [x] A shutdown during a connect destroys the client before the lock is freed.
- [x] Account mode holds no idle transaction per tick; a standby instance holds
      no reserved connection and never unlocks a lock it does not hold.

## Out of scope

Moving the session into ERP settings (its own ticket, the second PR of this
plan). The alert queue's retry policy (WX-4) and device approval (FB-5).

## Notes

Plan: docs/review-2026-11-29/plans/WP1-telegram-hub.md (lane L1, PR 1).
Migration 0261. Owner steps this PR does not do: delete the Telegram
variables from the dev backend, decide about replies typed during the outage
(reset `user_last_message_id` or not), create a new session with a phone
login and set it on prod only, and check that the uptime-monitor service
rebuilt. They are listed in docs/agents/erp-ops.md, "Facebook chat hub on
Telegram".
