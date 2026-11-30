---
id: RS-657
title: Facebook chat: approving a connection request can hand an account to whoever claimed its Facebook id
type: bug
status: in-review
priority: P2
created: 2026-11-29
reporter: jinhu
branch: fix/fb-chat-device-takeover
pr:
version: 1.491.3
related: []
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Review of 2026-11-29, finding FB-5 (security), with FB-6 and FB-9 on the
extension's side. The plan is
`docs/review-2026-11-29/plans/WP6-WP7-WP9-intake-wechat-extension.md`,
section C. `POST /api/fb-chat/enroll` is open and a device reports its own
Facebook user id, so approving a request that named an existing account's id
revoked the Chrome relaying it and handed the account over.

## Acceptance criteria

- [x] Approving a request never revokes an approved extension unless the manager chose to replace it and typed the pairing code shown in the new Chrome.
- [x] The pairing code of such a request is not shown in the ERP.
- [x] A request whose Facebook id changed since the manager looked answers 409.
- [x] Each replacement is recorded and announced in the hub's Telegram group.

## Out of scope

The plan's extension half (FB-6, FB-9) is not part of this ticket: landing
`fix/review-bridge` as 0.6.3, making `npm run release` build for production
by default, and pushing `master` and making it the remote's default branch.
All three wait for the owner's answer on which ERP the bridge runs against.

## Notes

Left as the plan decided: an account held by a legacy service client, or by
a revoked device, still moves at approval with one click, and its request
still shows its code. A legacy client that is still running loses the account
that way; no extension enrolls as one any more.
