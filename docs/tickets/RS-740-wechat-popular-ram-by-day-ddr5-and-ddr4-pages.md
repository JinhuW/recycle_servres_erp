---
id: RS-740
title: WeChat popular RAM by day, DDR5 and DDR4 pages
type: story
status: in-progress
priority: P2
created: 2026-12-20
reporter: jinhu
branch: JinhuW/wechat-ram-daily-wordcloud
pr:
version: 1.532.0
related: []
---

## Ask

> In the wechat monitor. I would like to chekc the daily popular ram report. 类似于词云的图，DDR5 and ddr4 should be a speerate page. This is for daily. also i would like to create an long term tracking for each type of ram (by the short code) we can deciate how popular the short code is and decide the market recycle price.

> ultrathink the design plan for this. I hope this page can help me decide the best price stragey for purchasing

> use brand + shortcode + speed + rank

> for group

> You can use different subpage for better group

## Context

The WeChat monitor stores each day's memory-module trading posts, but only as lines and per-line prices. There is no view of which RAM the traders talk about most, and no history to price from. Release 1 of `docs/superpowers/specs/2026-12-19-wechat-ram-buying-prices-design.md` reads every post into quotes (generation, brand, capacity, short code, speed, rank, form), stores them per day, and shows a daily word cloud per generation. Releases 2 and 3 build the long-term pages and suggested prices on the same quotes.

## Acceptance criteria

- [x] The Popular tab has DDR5 and DDR4 pages with their own addresses.
- [x] Words are sized by different traders, with buyers and sellers as options, and grouped by brand.
- [x] Posts missing speed or rank show as *not stated*.
- [x] It opens on the newest full day.
- [ ] Every stored day has a Popular page.
- [x] The page says how many groups had 3+ buyers with a usable price in the last 7 days.

## Out of scope

Long-term pages (release 2), suggested prices and Apply (release 3), memtrade changes, a phone layout.

## Notes

Plan: `docs/superpowers/plans/` (release 1). A group is DDR generation + brand + capacity + short code + speed + rank + form; a trader counts once per word however often they post.
