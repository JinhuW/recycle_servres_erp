---
id: RS-716
title: 2026-12-13 review: fix every verified finding from v1.511.0..v1.517.0
type: bug
status: done
priority: P2
created: 2026-12-13
reporter: jinhu
branch: fix/review-2026-12-13
pr: "#1382"
version: 1.517.1
related: [RS-705, RS-706, RS-711, RS-713, RS-714, RS-715]
---

## Ask

> /code-review all dev changes and fix all issue then merge to main.

## Context

Main already held all of dev, so the review covered everything merged to dev
since the 2026-12-06 review: `a0d0178c..3fdd16eb` (v1.511.0 → v1.517.0), 20
PRs. 12 area finders produced 77 candidates; 76 survived verification and a
gap sweep added 3. About 25 were important and introduced by the range, about
25 predate it, and the rest are minor. The per-area notes and verdicts are in
`docs/review-2026-12-13/` (F* = finder notes, V* = verdicts, `00-verify-map.md`
maps the verdict ids).

## Acceptance criteria

- [ ] Every finding in `docs/review-2026-12-13/` is fixed, or the PR says why it was left.
- [ ] Each backend fix has a test that failed before it.
- [ ] The fixes reach dev in one PR, and dev is released to main.

## Out of scope

Renumbering migration 0297, which sits below 0298/0299. It is deployed, and
renaming it would break the migration ledger.
