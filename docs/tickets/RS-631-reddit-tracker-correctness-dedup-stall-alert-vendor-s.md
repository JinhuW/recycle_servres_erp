---
id: RS-631
title: Reddit tracker correctness: dedup, stall alert, vendor subscription, DM cap, opt-out
type: bug
status: done
priority: P2
created: 2026-11-29
reporter: jinhu
branch: fix/reddit-tracker-correctness
pr: 1301
version: 1.495.0
related: [RS-630]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

The review of 2026-11-29 (`docs/review-2026-11-29/`, plan
`plans/WP2-WP8-reddit-tracker.md`, section B) found five correctness faults
around the Reddit monitor: a seller's RAM lot and SSD lot on two subreddits
were paired as one listing on their template body (RD-1); the stall alert
paged on one parked `failed` post and did not count a `duplicate` as judged
(RD-2); a subreddit added on the ERP page reached the redditapis.com monitor
only when someone ran a script by hand (RD-3); two tabs could pass the daily
first-DM cap (RD-5); and a manager's claim reopened an opted-out seller (RD-6).

Two PRs: B1 (tracker: RD-1, RD-2, RD-3) and B2 (ERP: RD-5, RD-6, and the
vendor key field, status and Sync now for RD-3).

## Acceptance criteria

- [ ] B1: across subreddits, a body-only match does not pair two posts whose titles name different kinds of goods, or share no size or model number.
- [ ] B1: the stall alert counts `failed` posts only when two or more wait, and counts `duplicate` as judged.
- [ ] B1: with a redditapis.com key stored, the api adds, removes and re-checks the vendor monitor's subreddits by itself, shows each subreddit's status on `GET /api/subreddits`, and pages when one stays unsynced for 45 minutes.
- [x] B2: the daily first-DM cap holds when two sends race; an opted-out seller a manager claims stays closed and off the badge.
- [x] B2: Monitors ▸ Reddit takes the vendor key, shows each subreddit's subscription status and has Sync now.

## Out of scope

RD-8 (moving the tracker's other secrets into the database): lane L6, which
reuses the `service_secrets` table B1 adds.

## Notes

Plan: `docs/review-2026-11-29/plans/WP2-WP8-reddit-tracker.md`. B1 (tracker) is #1295; B2 (ERP) is #1301.
