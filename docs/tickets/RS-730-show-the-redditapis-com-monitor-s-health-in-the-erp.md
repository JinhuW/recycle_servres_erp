---
id: RS-730
title: Show the redditapis.com monitor's health in the ERP and alert on it in Telegram
type: story
status: in-review
priority: P2
created: 2026-12-19
reporter: jinhu
branch: feat/reddit-vendor-health
pr:
version: 1.526.0
related: [RS-631, RS-701]
---

## Ask

> i noticed an reddit tracker in the local run, pls move to cloud

> seem a raddit script which is sending notification to me

> the notifcaition should send in the telegram instead of mac

> update the redditapis.com monitor to the telegram + ERP UI.

## Context

A launchd job on the owner's Mac (`reddit-watch`) had Claude check the tracker
every four hours and raised a macOS notification. It was the only thing that
read the redditapis.com monitor's own health. The tracker's vendor sync
(RS-631) compares subreddit lists and nothing else, so a paused monitor or a
stalled feed read as "in step" on the ERP page, and the webhook-quiet alert
needs 90 minutes and never sees one stalled feed while others deliver.

## Acceptance criteria

- [x] The tracker reads the monitor's health every 5 minutes with the key the ERP pushes.
- [x] Monitors ▸ Reddit ▸ Workflow ▸ Poll shows it, and marks a subreddit whose feed is behind.
- [x] Reddit · Workers in the ops group gets one alert when the monitor stops, feeds stay behind for 30 minutes, more than 10 deliveries fail in 24 hours, or the health can't be read for 45 minutes, and one when each clears.

## Out of scope

- Thresholds as settings. They can move to the page if they prove wrong.
- Pausing, resuming or redriving the monitor from the ERP.
- Turning off the Mac job: the cloud health check replaces it, outside this repo.

## Notes

- Feeds wait 30 minutes because the Mac job's reports from 2026-12-14 to
  2026-12-16 show vendor stalls that came and went on their own.
- `ceiling_reached` is not shown or alerted on: the vendor has reported it as
  true for weeks with 0 posts held back for that reason.
- Nothing is read until a redditapis.com key is saved under Set key. On
  2026-12-18 production had none.
