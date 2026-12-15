---
id: RS-718
title: Reddit tracker: a replaced AI key shows as out of sync, dev never pushes keys, and a refused key alerts once
type: bug
status: done
priority: P1
created: 2026-12-15
reporter: jinhu
branch: fix/reddit-key-drift
pr: "#1387"
version: 1.518.2
related: [RS-716, RS-630, RS-701]
---

## Ask

> fix the raddit tracker failure issue and a few alerts already sent to telegram

## Context

The tracker judged no post from 2026-12-07 to 2026-12-15. Its OpenRouter key
(`…8fc5`) answered `401 User not found`, while the ERP held another key
(`…07a7`) marked synced. The dev ERP names the production tracker in
`TRACKER_API_URL`, and its nightly redeploy imported its env key and pushed it.
v1.517.1 (RS-716) stopped that push; nothing restored the good key, and nothing
on the ERP page showed the mismatch. The ops group got two standing alerts plus
a digest line every 15 minutes.

## Acceptance criteria

- [x] Production judges posts again with a working key.
- [x] `GET /api/ai/providers` reports `trackerSynced: false` when the tracker
      holds another key, or none, and keeps the recorded state when the tracker
      can't be asked.
- [x] Saving, retrying or removing a key on a copy of production sends nothing
      to the tracker.
- [x] The error digest carries a refused key or an empty balance once per
      outage, while `/api/stats` still shows the latest refusal.

## Out of scope

- The redditapis.com key (`pushSecretToTracker`): a save on dev still reaches
  the production tracker. It has no boot import, so nothing pushes it unasked.
- Pointing dev at a tracker of its own.

## Notes

- A manager saved a new key (`…b8ef`) on the production ERP at 11:14:42 UTC on
  2026-12-15, which ended the outage.
- The repeats are dropped in the digest rather than at the log call, because
  `/api/stats` shows an outside probe the last evaluate error of the past four
  hours.
