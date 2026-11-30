---
id: RS-662
title: "reddit_marketing: remove the Atom/RSS reader"
type: bug
status: in-review
priority: P2
created: 2026-11-29
reporter: jinhu
branch: fix/ai-key-removal-lock
pr:
version:
related: []
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

Also relevant, from 2026-11-22: "clean up all code of using the reddit rss feeds".

## Context

Finding RD-4 of the 2026-11-29 review. `reddit_marketing` (Threadline, its
own repo, no ticket folder) still polled Reddit's logged-out subreddit feeds,
which Reddit withdrew about 2026-11-16. Production there has no Reddit app,
so every poll answered 404 and was logged as a skipped subreddit.

## Acceptance criteria

- [x] The public reader, its feed parser, the proxy setting and `undici` are removed; nothing else reads Reddit without an app.
- [x] Without a Reddit app, `reddit.poll` is not scheduled, old schedulers are removed, and the worker warns once at start.
- [ ] The branch is pushed, CI is green there, and it is released (owner decision).

## Out of scope

A replacement post source (a Reddit app, or redditapis.com). Owner decision.

## Notes

- One commit, `d4e95f8`, on the local branch `fix/remove-atom-reader` in the
  worktree `reddit_marketing-rd4`, next to the repo. Not pushed, by instruction:
  after it deploys Threadline finds no new conversations until it has a source.
- Local results: typecheck and lint clean; the three test files the change
  touches pass (20 tests). Four other worker test files need Redis, which the
  Mac lacks; they fail the same way on untouched `origin/main`.
- After deploy: delete `REDDIT_READ_PROXY_URL` from the worker's environment.
