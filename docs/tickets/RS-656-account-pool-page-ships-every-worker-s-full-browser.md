---
id: RS-656
title: Account pool page ships every worker's full browser session, and a save can overwrite a newer one
type: bug
status: done
priority: P1
created: 2026-11-29
reporter: jinhu
branch: fix/pool-session-view
pr: 1292
version: 1.495.1
related: [RS-621, RS-419]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Review findings OP-2, FB-7 and OP-3 (docs/review-2026-11-29). Since RS-419 a
worker saves the browser's whole storage state into `fb_pool_accounts.cookie_enc`,
and RS-621 raised that save to 16 MiB. The pool snapshot unseals and returns
that whole text for every account, and the account editor sends it back on
every save. Past 1 MiB the save is refused with 413, whatever field changed.
A page loaded before a worker's half-hourly save also writes its older copy
over the newer session.

## Acceptance criteria

- [x] `GET /api/facebook-pool` returns, for a worker-saved session, the cookies only and what the session holds; never the site storage. A pool of sessions of 2 MiB each answers in well under 1 MiB.
- [x] `PUT /api/facebook-pool/:no` leaves `cookie_enc`, `cookie_uid`, `cookie_at` and `cookie_by` untouched when the cookie is absent, marked kept, or reads the same as what the page was shown.
- [x] Replacing a stored session needs the `cookieAt` the page loaded; a mismatch is 409 `fpCookieStale` and nothing is written.
- [x] The editor sends a new cookie only when the manager typed one, and the token only when it changed.
- [x] `/api/facebook-pool/*` stays on the 1 MiB body cap.
- [x] No Facebook worker is restarted and no saved session is rewritten by the release.

## Out of scope

Trimming the worker's IndexedDB export (tracker side). A confirmation step
before a manager replaces the session of an account that is on a worker.

## Notes

Migration 0270. Plan: docs/review-2026-11-29/plans/WP4-WP5-pool-printer-po.md, section A.

Beyond the plan: a page that was shown a session's cookies-only view sends its
edit as `edit`, not `draft`. A backend from before this release reads no draft
there and answers 400, where it would have stored the view as the whole
session; this closes the plan's one rollback hazard. The API reads either name.
