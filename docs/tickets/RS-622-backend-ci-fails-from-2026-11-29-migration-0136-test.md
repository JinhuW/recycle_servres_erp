---
id: RS-622
title: Backend CI fails from 2026-11-29: migration 0136 test ages out of the pairing window
type: bug
status: in-review
priority: P1
created: 2026-11-29
reporter: jinhu
branch: fix/bank-ignore-test-clock
pr: 1271
version: 1.486.2
related: [RS-621]
---

## Ask

> Go ahead and deploy it

(The owner, about PR #1267 / RS-621. Its squash-merge to `dev` then failed
`backend-tests` on a test it doesn't touch, which blocks the release.)

## Context

`tests/bank-ignore-rules.test.ts` › "0136 ignores what was unlinked before
Aug 2026, pairs whole" started failing on 2026-11-29 with no code change:

> AssertionError: expected false to be true — tests/bank-ignore-rules.test.ts:317 `expect(r.get('m-settle')?.ignored).toBe(true)`

Its rows are pinned to migration 0136's fixed Aug 2026 boundary (a PayPal
charge at 2026-07-31 20:00 Denver, i.e. 08-01 02:00 UTC). `autoPair` only
reaches rows posted within the last `PAIR_REACH_DAYS` = 120 days
(`src/banktx/sync.ts:36,496`), so from 2026-11-29 ~02:00 UTC the sync no
longer pairs the PayPal and Mercury legs, 0136's "ignore a group whole" step
has no group to act on, and the settlement leg stays un-ignored. The
`pair_id` equality check above it still passed because both were NULL.
Production is unaffected: 0136 already ran there.

## Acceptance criteria

- [x] The test pairs the two legs itself before replaying 0136, so it keeps
      testing the migration whatever today's date is.
- [x] It asserts the pair id is not NULL, so a missing pair can't pass
      silently again.
- [x] The backend suite passes.

## Out of scope

The 120-day reach itself, which is intended behaviour.
