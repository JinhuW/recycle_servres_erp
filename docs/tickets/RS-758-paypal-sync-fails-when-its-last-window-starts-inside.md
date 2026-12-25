---
id: RS-758
title: PayPal sync fails when its last window starts inside PayPal's refresh lag
type: bug
status: in-review
priority: P2
created: 2026-12-23
reporter: jinhu
branch: fix/paypal-tail-window
pr: 1444
version: 1.543.3
related: []
---

## Ask

From the nightly Railway inspection routine (production `backend`, v1.532.1),
logged on 2026-12-23 at 03:24:44 UTC:

> `sync failed for a source` `{"module":"banktx","source":"paypal","error":"paypal GET /v1/reporting/transactions failed: HTTP 404 {\"name\":\"INVALID_REQUEST\",\"message\":\"Data for the given start date is not available.\",\"debug_id\":\"eb5359471fb08\",\"details\":[],\"links\":[]}"}`

## Context

`paypalProvider.fetchSince` (`apps/backend/src/banktx/paypal.ts`) splits the
range from the sync cursor to now into 31-day Transaction Search windows. It
cut them forward from the start, so when the range was a little over a multiple
of 31 days (the weekly 60-day deep pass, or a pending row near 62 or 93 days
old holding the window open) the last window started seconds or minutes before
now. Transaction Search trails real time by up to a few hours and refuses a
`start_date` past its last refresh with this 404. The error fails the whole
PayPal pass, so that run inserted nothing and kept its cursor. The next run
usually succeeded because its range had moved.

## Acceptance criteria

- [x] No Transaction Search window starts later than 31 days before now unless
      the whole range is shorter than that.
- [x] The windows still cover the range end to end, each at most 31 days.
- [x] `tests/paypal-transaction-search.test.ts` reproduces the 404 with a range
      of 62 days plus a minute and passes with the fix.

## Out of scope

Retrying the pass, or reading `last_refreshed_datetime`. Windows cut back from
now never start inside the lag, so neither is needed.
