---
id: RS-693
title: Telegram hub replays old posts to buyers when it falls back to the bot
type: bug
status: done
priority: P1
created: 2026-12-06
reporter: jinhu
branch: fix/rs-693-telegram-bot-replay
pr: "#1360"
version: 1.511.4
related: []
---

## Ask

> /code-review review all dev to main changes.
>
> fan out agents to review all updated code in the past week, afterword. Pls create an detailed implementation plan for fixing them.

Then, on the plan: "yes. Go ahead and start the implementation." 

## Context

When the hub leaves account mode for the bot, the bot resumes from a stale getUpdates offset and queues up to 24 h of the account's own mirror posts as replies, which the extension types to buyers. A mistyped api_id silently clears the stored one and triggers exactly that switch.

Found in the 2026-12-06 review; plan lane B1 in
`docs/review-2026-12-06/PLAN.md`. Finding ids: WT-4, WT-1, WT-3, WX-5 (evidence in
`docs/review-2026-12-06/verdicts/`).

## Acceptance criteria

- [ ] A bot tick right after account mode queues nothing.
- [ ] A non-numeric api_id is refused by the form and by the route (400).
- [ ] A reply in the new group whose message id collides with an old group's is queued.
- [ ] The uptime check's alert window comes from the cron slot, not the probe time.

## Out of scope

The other lanes of the plan.
