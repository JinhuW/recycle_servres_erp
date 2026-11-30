# memtrade: Run now (read the day in progress up to the claim)

The ERP side shipped with RS-623. memtrade lives on the office Mac
(`~/Projects/wehat_ai/memtrade`), outside this repo. This file is the memtrade half.

**Status: done on 2026-11-29.** Report days have run midnight to midnight ET
since RS-625 (that same day), so every "08:00" below now reads "midnight", and
the scheduled run is at 00:05 ET. The last section, *409 day_complete*, is new
and optional.
- `src/erp.ts`: `claimRerun` passes `until` on through when the claim says
  `untilNow`. `buildErpDay` sends `partial: true` for a day whose saved window
  ends before its 08:00.
- `src/cli.ts`: `run --date D --until ISO` cuts the window off at `until`, and
  `rerun` passes the claim's `until` through.
- `tests/erp.test.ts` covers both changes.

That day memtrade pushed 2026-11-30 as a partial day (Nov 29 08:00 →
09:00:58 ET), and the ERP accepted it. The files as they were before the change
are in `~/memtrade-backup-2026-11-29/` on that Mac, because memtrade's git repo has no
commits.

## What the ERP sends now

`POST /api/wechat-market/push/reruns/claim` (same `wechat:write` token) answers
`204`, or one of these two bodies:

```jsonc
{ "id": "<uuid>", "date": "2026-11-28" }                 // plain re-run, unchanged
{ "id": "<uuid>", "date": "2026-11-29",
  "untilNow": true, "until": "2026-11-29T11:47:12.345Z" } // Run now
```

A Run now names the report day **still in progress**. That is the day whose
08:00 → 08:00 ET window ends at the next 08:00 ET (`currentReportDate` in
`packages/shared/src/wechatMarket.ts`). It is usually not stored yet.

`PUT /api/wechat-market/push/days/:date` accepts an optional
`"partial": true`. A day pushed with it reads as partial on the page ("So far ·
through <windowEnd> ET") until a push without it replaces the day.

## The change in memtrade

1. **`src/erp.ts`.** Extend the claim type with `untilNow?: true; until?: string`,
   and the day payload with `partial?: boolean`.
2. **The rerun poller (`rerun` command).** When the claim has `untilNow`, run the
   day with a cut-off: window start = `date − 1 day, 08:00 ET`, window end =
   `min(date 08:00 ET, until)`. Otherwise run exactly as now (`run --date D`).
   Suggested CLI: `run --date D --until <ISO>`.
3. **The push.** For a cut-off run, send `windowEnd` = the cut-off and
   `partial: true`. The rest of the payload and the points batches are as usual.
4. **The archive.** Don't let a partial run mark the day done in the SQLite
   archive. The 08:00 ET run has to build and push that day in full, which
   replaces the partial one. If the archive keys "pushed" by date, keep a partial
   flag next to it, or skip recording a partial push.
5. **Skip partial days in the degraded-repair pass** (the 08:00 run redoes
   degraded days of the last 14). The scheduled run covers them anyway.
6. **Keep the lock** shared with the 08:00 run, so a Run now and the scheduled
   run never overlap.
7. Finish through `POST /push/reruns/<id>/finish` as today (`ok`, `degraded`, `error`).

## Until this ships

Today's memtrade ignores the new fields and runs `run --date D` for a window
that hasn't ended. If it reads the messages it has so far and pushes the
scheduled window end, the ERP still shows the day as partial, because the
window end is after the push time. If it refuses a window in the future, the
re-run fails, and the page shows memtrade's error.

## Check

- `pnpm test` in memtrade.
- On the page, click **Run now**. Within about a minute the claim shows
  *Picked up by memtrade*, then the day appears with the "So far" chip.
- After the next 08:00 ET run the chip is gone and the day is whole.

## Prompt for a Claude session on the office Mac

> In ~/Projects/wehat_ai/memtrade, implement the ERP's Run now contract
> described in the monorepo's `docs/handoffs/memtrade-run-until-now.md` (copy
> below). The rerun claim may now carry `untilNow: true` and `until` (ISO).
> Then run that day's window only up to `min(08:00 ET of date, until)`, push it
> with `windowEnd` = that cut-off and `partial: true`, don't record it as the
> finished day so the 08:00 run still pushes it in full, and keep the shared
> lock. Plain claims behave exactly as before. Add tests and run them.

## 409 day_complete (ERP v1.489.13)

`PUT /push/days/:date` answers `409 {"error":"day_complete"}` when the push is
partial (`partial: true`, or a `windowEnd` still to come) and the ERP already
holds that day in full. Nothing is replaced, and the ERP has already closed
the Run now as done. This happens only when a Run now claimed just before
midnight ET is still waiting for the lock when the 00:05 run pushes the day.

memtrade's half (optional; the ERP is correct without it):

1. In `src/erp.ts`, treat that 409 as "nothing to do": skip the points
   batches and do not call `/push/reruns/<id>/finish` (it would answer
   `409 not_running`).
2. Release the shared lock and leave the archive untouched, as after any
   Run now.
3. A claim for a Run now can now arrive **without** `untilNow` when its day
   ended before the claim. Nothing to change: it is a plain re-run.

To check on the office Mac, since the ERP side was written without memtrade's
source:

- A non-2xx answer to the day PUT must stop the run before the points
  batches. Batches sent without a `pushId` after a refused day would be added
  to the full day's evidence.
- The 409 must not be retried in a loop, must not leave the shared lock held,
  and must not mark the day as pushed in the archive.
- A `409 not_running` from `/finish` must not crash the poller.
