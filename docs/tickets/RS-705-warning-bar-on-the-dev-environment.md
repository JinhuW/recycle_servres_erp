---
id: RS-705
title: Warning bar on the dev environment
type: story
status: in-progress
priority: P2
created: 2026-12-06
reporter: jinhu
branch: feat/dev-env-warning-bar
pr:
version: 1.512.0
related: []
---

## Ask

> Pls add an warning bar on top of dev environments. Tell User that any opertaion in the dev will be overrideed.

## Context

`inventory-dev.recycleservers.com` (Worker `recycle-erp-dev`, Railway `backend-dev`)
looks exactly like production. Its database is replaced by a scrubbed copy of
prod every night by the `db-sync` cron (`deploy/railway-sync/`, `0 4 * * *` UTC),
so anything entered there — orders, inventory, settings — is gone the next
morning. Nothing on screen said so.

## Acceptance criteria

- [x] On `inventory-dev.recycleservers.com` a warning bar is pinned to the top
      of every screen, desktop and phone shells, logged in or not, saying it is
      the dev environment and that changes are overwritten by a copy of
      production every night.
- [x] The bar does not cover content: both shells shrink to make room.
- [x] Production hostnames and local `pnpm dev` show no bar.
- [x] The text is translated (English and Chinese).

## Out of scope

- A dismiss button: the warning is the point, and dev users switch tabs between
  prod and dev.
- Showing it on the public `/shop/` catalog.
