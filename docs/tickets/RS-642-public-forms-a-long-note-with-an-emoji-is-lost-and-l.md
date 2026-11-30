---
id: RS-642
title: Public forms: a long note with an emoji is lost, and lead alerts can block the Telegram queue
type: bug
status: in-review
priority: P2
created: 2026-11-29
reporter: jinhu
branch: fix/public-form-emoji-cut
pr:
version: 1.489.8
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
- [ ] Lead alerts are sent with link previews off.
- [ ] An alert Telegram refuses for its content is skipped after 5 tries and never stops the mirror or later alerts.
- [ ] A submission with the hidden field filled is stored as `spam`, with what the field held, and raises no notification or Telegram alert.
- [ ] The ERP accepts the old field name (`website`) and the new one (`rs_hp`).
- [ ] ram4cash and home_page send the new field and no longer drop the lead in the browser.

## Out of scope

Moving `WEB_LEAD_TELEGRAM_CHAT_ID` into Settings (WX-5).

## Notes

The two sites change in their own repos, and deploy only after the ERP
release that reads `rs_hp` is on production.
