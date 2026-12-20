---
id: RS-731
title: Reddit monitor status page, and its key on a Settings tab
type: story
status: done
priority: P2
created: 2026-12-19
reporter: jinhu
branch: feat/reddit-status-settings
pr: 1416
version: 1.527.0
related: [RS-730]
---

## Ask

> create a status page, The key should be set in the setting page of the Monitors -> reddit -> setting

## Context

RS-730 (v1.526.0) put the redditapis.com monitor's health in one line under
Workflow ▸ Poll, next to a Set key button. Both were hard to find.

## Acceptance criteria

- [x] Monitors ▸ Reddit has a Status tab listing current problems, the monitor's health, the workers and each subreddit's feed.
- [x] Monitors ▸ Reddit has a Settings tab, for managers, where the redditapis.com key is saved, replaced and removed.
- [x] Workflow ▸ Poll no longer takes the key; without one, it and Status link to Settings.

## Out of scope

- Moving the model, stall alert, output cap and low-credit alert from Workflow ▸ Evaluate to Settings.

## Notes

- Status never says all is well without a reading: a missing key, no reading yet, or unreadable workers each count as a problem.
