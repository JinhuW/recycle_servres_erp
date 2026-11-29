---
id: RS-624
title: WeChat report days named by the day their window starts
type: feature
status: done
priority: P2
created: 2026-11-29
reporter: jinhu
branch: feat/wechat-name-by-start-day
pr: 1277
version: 1.488.0
related: [RS-623]
---

## Ask

> also when i re-run the wechat monitoring, it should include the current date. for example i just re-run it, it still only show the nov 28 instead of nov 29

Then, asked whether today's messages (Nov 29 08:00 ET onward, labelled Nov 30
under the old naming) should show as Nov 29: "Name by start day".

## Context

RS-623 added Run now for the report day in progress. Days were named by the
08:00 ET that ends their window (memtrade's name), so after 08:00 ET on Nov 29
the day in progress read as Nov 30. The owner wants a day's messages under
that day's date.

## Acceptance criteria

- [x] A report day is named by the day its 08:00 → 08:00 ET window starts:
      2026-11-29 is Nov 29 08:00 → Nov 30 08:00 ET.
- [x] Every stored day, with its lines, groups, posts, re-runs and warning
      acknowledgements, moves back one day (migration 0260).
- [x] memtrade keeps pushing and claiming by the end date, unchanged; the push
      routes convert.
- [x] Run now on Nov 29 after 08:00 ET builds Nov 29.
- [x] The MCP tools describe and use the new naming.

## Out of scope

Changing memtrade's own date names: the ERP converts at its push routes, so the
office Mac needs no change.

## Notes

Dry-run of 0260 against production inside a rolled-back transaction: 43 days,
28,797 lines and 125,586 posts moved back one day in 16 s.
