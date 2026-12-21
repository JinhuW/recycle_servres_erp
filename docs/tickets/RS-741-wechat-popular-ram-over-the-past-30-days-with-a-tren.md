---
id: RS-741
title: WeChat popular RAM over the past 30 days, with a trend per module
type: story
status: done
priority: P2
created: 2026-12-21
reporter: jinhu
branch: JinhuW/molly
pr: 1431
version: 1.533.0
related: [RS-740]
---

## Ask

> This popular information should be an trend in the past 30 days instead of selected day.

## Context

Monitors ▸ WeChat ▸ Popular (RS-740, v1.532.0) ranks the RAM of the one day picked in the
day nav: `readPopularRam` (`apps/backend/src/lib/wechatRam.ts`) counts only that day's
quotes, and the tab follows the day nav (`DesktopWechat.tsx`). One day is noisy and says
nothing about direction. The quotes already sit per day in `wechat_ram_quotes`, and the
30-day window used to fill missing details already exists. Asked to clarify, the owner
chose a 30-day cloud with a trend per module, and bid/ask from the last 7 days.

## Acceptance criteria

- [x] The cloud and list count different traders over the 30 days ending on the newest
      full day; each trader counts once per module across the window.
- [x] The buyer/seller lean is over the 30 days too.
- [x] Bid and ask come from each trader's newest usable price in the last 7 days.
- [x] Each word's card and a new list column show a 30-day sparkline of daily traders and
      a rising / falling / steady mark (last 7 days vs the 7 before); the list sorts by it.
- [x] The tab says which 30 days it covers; the day nav doesn't change it and is hidden there.
- [x] Days not built under the current rules, or half pushed, are left out of the window.

## Out of scope

Picking another window length; long-term per-code pages (release 2); suggested prices
(release 3); a phone layout.

## Notes

The endpoint stays `GET /days/:date/popular?ddr=`, with `date` now the window's end, so no
new route. Trend: rising when the last 7 days have at least 25% and 2 more different
traders than the 7 before, falling the mirror, otherwise steady.
