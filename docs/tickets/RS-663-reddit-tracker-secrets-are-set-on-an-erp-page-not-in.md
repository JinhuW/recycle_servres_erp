---
id: RS-663
title: Reddit tracker secrets are set on an ERP page, not in Railway variables
type: story
status: backlog
priority: P3
created: 2026-11-29
reporter: jinhu
branch: fix/ai-key-removal-lock
pr:
version:
related: []
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Finding RD-8. The Reddit tracker still reads `REDDIT_CLIENT_ID`,
`REDDIT_CLIENT_SECRET` and `REDDITAPIS_WEBHOOK_SECRET` from Railway variables,
against the rule that secrets are set in the ERP. Not started.

## Acceptance criteria

- [ ] A manager sets the Reddit app and the redditapis.com webhook secret on an ERP page; the tracker picks them up without a redeploy.
- [ ] With the three variables deleted from Railway, `POST /webhooks/redditapis` still answers 401 to an unsigned request and 200 to a signed one.

## Out of scope

—

## Notes

- Design: `docs/review-2026-11-29/plans/WP11-ai-config-ops.md`, section B.
  That section was written before the tracker got its own secret store
  (`trackers/reddit/src/secrets.ts`, `service_secrets`, RS-631), which today
  holds only `redditapis_key` and has no env-import marker. Build on that
  store, and on the ERP's `tracker_secrets` side once it is on `dev`; the
  plan's migrations 0018 and 0280 would otherwise create the same tables twice.
- The PR changes how production secrets are loaded: leave it for the owner to
  merge.
