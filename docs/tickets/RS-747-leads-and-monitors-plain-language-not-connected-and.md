---
id: RS-747
title: Leads and Monitors: plain-language not-connected and empty states
type: bug
status: in-progress
priority: P2
created: 2026-12-21
reporter: jinhu
branch: JinhuW/ui-review-tickets
pr:
version:
related: []
---

## Ask

> work as an expertise as a PM and UI UX design.
>
> Review all UI deisgn of my ERP syste by using the playwright and provide some UI improvement ideas.
>
> Pls fan out as much as possible agents to accelerate the overall review progress.

> Pls make sure you will review both for manager and purchaser view.

> go ahead and fix all of them.

## Context

The review found every Reddit tracker tab, Settings included, showing only "Set TRACKER_API_URL and TRACKER_API_TOKEN on the backend"; similar developer text for eBay, WeChat (`memtrade`, `wechat:write`) and Facebook Telegram (`api_id`, `api_hash`); Reddit Pool saying every seller is claimed when nothing was ever imported, and My leads looping back to it; Fleet pool and strip defaulting to filters that hide everything; a live "Start the round now" with no cities; Cities offering an import that isn't there; fleet jargon; website leads showing raw codes with no next step for quotes; four filter-chip styles.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

Owner decisions, 2026-12-21: Ready to Pay with uncounted items asks to confirm (no hard block); Submit gets honest copy and lands on the PO (no one-flow redesign); the dead Settings ▸ General toggles are hidden; the phone drops its offline promise.

## Acceptance criteria

- [ ] Unconfigured monitors show a plain-language Not connected card that says what the monitor does and links to the right Settings page; no env var names reach the UI; Tracker Settings stays usable where possible.
- [ ] Empty states say why the list is empty (never imported, filtered out, all claimed) and offer one action.
- [ ] Fleet pool and the worker strip default to All.
- [ ] Start the round is disabled with its reason when no cities exist; Cities' empty text matches its controls.
- [ ] Fleet labels are plain words, with technical detail in tooltips or collapsed sections.
- [ ] Website leads show readable labels, give quotes a primary next step, and save one way per card.
- [ ] Leads and Monitors use one filter-chip pattern; the Facebook chats third column is hidden until a chat is selected.

## Out of scope

Any change to workers, sessions or the fleet agent: this is UI-only and causes no Facebook login.
