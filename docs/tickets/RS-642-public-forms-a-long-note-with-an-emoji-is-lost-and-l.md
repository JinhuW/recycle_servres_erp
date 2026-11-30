---
id: RS-642
title: Public forms: a long note with an emoji is lost, and lead alerts can block the Telegram queue
type: bug
status: done
priority: P2
created: 2026-11-29
reporter: jinhu
branch: fix/public-form-emoji-cut
pr: 1299
version: 1.494.1
related: []
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Review of 2026-11-29, findings WX-2, WX-3, WX-4 and WX-9. The plan is
`docs/review-2026-11-29/plans/WP6-WP7-WP9-intake-wechat-extension.md`,
section A. It ships as three PRs: the text cut (WX-2), the spam trap (WX-9,
ERP half), and the Telegram alert queue (WX-3, WX-4), which waits for the
Telegram hub session change it shares a file with.

## Acceptance criteria

- [x] A note or name cut at a surrogate pair is stored and answers 201.
- [x] Lead alerts are sent with link previews off.
- [x] An alert Telegram refuses for its content is skipped after 5 tries and never stops the mirror or later alerts.
- [x] A submission with the hidden field filled is stored as `spam`, with what the field held, and raises no notification or Telegram alert.
- [x] The ERP accepts the old field name (`website`) and the new one (`rs_hp`).
- [ ] ram4cash and home_page send the new field and no longer drop the lead in the browser. (Committed on a local branch `fix/honeypot-field` in each repo; the owner deploys them once this is on production.)

## Out of scope

Moving `WEB_LEAD_TELEGRAM_CHAT_ID` into Settings (WX-5).

## Notes

The two sites change in their own repos, and deploy only after the ERP
release that reads `rs_hp` is on production.

Shipped as three PRs: #1286 (v1.489.8, the text cut), #1291 (v1.491.1, the
spam trap) and #1299 (v1.494.1, the alert queue). `version:` names the last.
In the alert queue, a refusal "of the message itself" is a plain 400 that
names neither the chat nor the session; the plan's wider rule would have
counted an account or token problem against every alert.
