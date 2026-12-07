# Facebook fleet tuning log

This log records each change to what the ERP fleet searches and when. Each
entry gives the numbers that justified it and the check that judges it. Add a
new entry on top; don't rewrite an old one. A follow-up result goes under its
entry's *Follow-up* heading.

The settings live in the ERP database (`fleet_settings`, `fleet_items`,
`fleet_cities`), not in `trackers/facebook/configs/master.toml`. Change them
on the ERP's Fleet pages. None of them causes a Facebook login. Search
settings (`fleet_settings.search`) reach a running worker only at its next
claim (`fleet/claim.ts`), and that is never a reason to restart one (root
`AGENTS.md` → *First rule*).

## How to measure

Each metric comes from one of two prod databases, both read-only:

- **ERP** (`recycle-erp-experiment` → Postgres): `fleet_tasks.result`
  holds each search's counts, and `fleet_minutes` holds the budget used.
- **Coordinator** (`facebook-tracker` → postgres): `alert_messages` holds
  each Telegram alert, and `alert_reactions` holds partner reactions. A
  reaction is the only quality signal, so a hit rate is a lower bound.

Use a session with `default_transaction_read_only = on`. The queries:

```sql
-- ERP: searches, cards and alerts by Eastern hour (last 14 days)
SELECT extract(hour FROM done_at AT TIME ZONE 'America/New_York')::int h, count(*) searches,
  sum((result->>'alerted')::int) alerts
FROM fleet_tasks WHERE state='done' AND kind='search' AND done_at > now() - interval '14 days'
GROUP BY 1 ORDER BY 1;

-- ERP: daily searches, accounts, alerts (Eastern day)
SELECT (done_at AT TIME ZONE 'America/New_York')::date d, count(*) searches, count(DISTINCT account_no) accts,
  sum((result->>'alerted')::int) alerts, round(avg((result->>'seconds')::numeric)/60,1) avg_min
FROM fleet_tasks WHERE state='done' AND kind='search' AND done_at > now() - interval '14 days'
GROUP BY 1 ORDER BY 1;

-- ERP: budget used per Eastern day
SELECT day, count(*) accts, round(sum(minutes)) total_min, count(*) FILTER (WHERE minutes >= 350) at_budget
FROM fleet_minutes WHERE day > current_date - 8 GROUP BY 1 ORDER BY 1;

-- ERP: cities with no AI pass ever (removal candidates)
SELECT c.name, count(*) searches FROM fleet_tasks t JOIN fleet_cities c ON c.slug=t.city
WHERE t.state='done' AND t.kind='search' AND c.enabled
GROUP BY 1 HAVING sum((t.result->>'passed')::int) = 0 ORDER BY 2 DESC;

-- Coordinator: alerts and partner reactions by item and lot size
WITH a AS (SELECT m.*, EXISTS (SELECT 1 FROM alert_reactions r WHERE r.chat_id=m.chat_id
  AND r.message_id=m.message_id AND r.emoji <> '[]') hit FROM alert_messages m WHERE part=1)
SELECT item_name, CASE WHEN unit_count<10 THEN '5-9' WHEN unit_count<20 THEN '10-19'
  WHEN unit_count<50 THEN '20-49' ELSE '50+' END band, count(*) alerts, count(*) FILTER (WHERE hit) hits
FROM a WHERE sent_at::timestamptz > now() - interval '30 days' GROUP BY 1,2 ORDER BY 1,2;

-- Coordinator: hours from alert to first reaction, night vs day
WITH r AS (SELECT m.sent_at::timestamptz s, min(x.first_reacted_at::timestamptz) f FROM alert_messages m
  JOIN alert_reactions x ON x.chat_id=m.chat_id AND x.message_id=m.message_id AND x.emoji<>'[]'
  WHERE m.part=1 GROUP BY 1)
SELECT extract(hour FROM s AT TIME ZONE 'America/New_York') < 7 AS night, count(*),
  percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM f-s)/3600) p50_h FROM r GROUP BY 1;
```

An alert credits only the first city that saw the listing. A city with no
alerts may still overlap a neighbour, so remove a city for having no AI
passes, not for having no alerts.

---

## 2026-12-06: spread the day, raise the lot minimum, trim cities

Applied at about 18:10 UTC with the owner's approval. The writes went through
`fleet/cities.ts` (`saveSettings`, `upsertItems`, `removeCity`, `updateCity`)
and then `reconcile`, with `updated_by` left NULL.

### Baseline before the change

| Metric | Value | Window |
| --- | --- | --- |
| Searches 00:00–06:00 ET | 6,955 of 8,093 (86%) | 14 days |
| Alerts sent 00:00–07:00 ET | 339 of 545 (62%) | 30 days |
| Median wait for a reaction, alert sent 07–24 ET | 0.3 h (50 reactions) | since 2026-09-05 |
| Median wait for a reaction, alert sent 00–07 ET | 4.5 h (28 reactions) | since 2026-09-05 |
| Budget used | 2,234–3,514 of 4,680 min/day (13 accounts × 360) | Dec 2–6 |
| Searches per day | 328–751 | Nov 15–Dec 6 |
| Alerts per day (ERP results) | 8–26 | Nov 15–Dec 6 |
| Weekly partner hit rate | 3.3–3.4% | weeks of Nov 23 and Nov 30 |
| RAM 5–9 unit lots | 574 alerts, 1 reaction | since 2026-09-05 |
| RAM 10+ unit lots | 466 alerts, 75 reactions (16%) | since 2026-09-05 |
| SSD | 33 alerts, 0 reactions; about 30% of search minutes | 30 days |
| AI score 4 / 5 | 21 of 824 (2.5%) / 57 of 305 (19%) | since 2026-09-05 |
| Cities with no alert | 172 of 416 (30 days); 146 since 2026-10-27 | — |
| Cities with no AI pass | 22, about 67 search-hours | since 2026-10-27 |
| Alerts per 1,000 searches | California 58; other regions 19–27 | 30 days |
| Alerts per 1,000 searches by tier | 1/day 23, 2/day 40, 3/day 43 | 30 days |
| RAM searches at the 120-card cap | about 50% | 30 days |

### What changed

| Setting | Before | After | Why |
| --- | --- | --- | --- |
| `pace_percent` | 15 | 100 | Unpaced accounts spent their whole budget from midnight ET. Pacing allows `budget × elapsed/1440 + 30` minutes, so searching should now run to about 1–2 pm ET. |
| `search.min_unit_count` | 5 | 10 | RAM lots of 5–9 units got 1 reaction in 574 alerts. |
| `search.date_listed` | `["last 7 days","last 7 days"]` | `"last 7 days"` | Duplicate entry. |
| `enterprise_ssd.every_days` | 2 | 7 | SSD got 0 reactions in 30 days. The owner can turn it off instead. |
| Cities removed (22) | enabled | disabled | No AI pass since 2026-10-27: Anchorage, Fairbanks, Juneau, Delta Junction AK; Bismarck, Ellendale, Grand Forks, Williston ND; Butte, Great Falls, Miles City, Philipsburg MT; Sheridan WY; Houghton MI; Caribou ME; Malone NY; Mobile AL; New Orleans LA; Pecos TX; Hermiston, Medford OR; Spokane WA. |
| `per_day` 1 → 2 | — | — | Pikeville KY (8 alerts in 30 days), Fernley NV (6), Tullahoma TN, Athens OH, Rockdale TX (5 each). |
| `per_day` → 1 | 2–3 | 1 | Tampa FL and Seattle WA (were 3); Atlantic City NJ, Harrisburg PA, Hicksville NY (were 2). Each had at most 1 alert from 75–108 searches. |

After the change, 394 cities are enabled: 42 at 2 searches a day and 13 at 3.

### Follow-up, due 2026-12-13

- [ ] Searches spread past 06:00 ET, and the share run 00:00–06:00 is well under 86%.
- [ ] Every enabled city is still searched each day. Few RAM tasks run more than 6 h late, and `fleet_minutes` shows accounts under budget.
- [ ] RAM alerts per day fall by about half, and partner reactions per day hold steady.
- [ ] Every worker has claimed again since the change, so it runs with `min_unit_count` 10.
- [ ] Account losses (`fleet_worker_state_events`: CHECKPOINT, SESSION_EXPIRED) are not above the baseline.
- [ ] Re-run the no-AI-pass query to find the next removal candidates.

### Open questions

- **A daytime start.** Pacing always counts from midnight Eastern. A "pace from" hour (for example 07:00) in `pacedAllowance` would keep searching in human hours. This needs a ticket.
- **More California cities.** Each new location needs a slug check before it searches.
- **The 120-card cap.** About half of RAM searches hit `max_results`, so listings ranked beyond 120 go unseen. Test a higher cap in a few metros.
- **Local pickup only.** `delivery_method` is `local_pick_up`, which hides lots offered only with shipping. A one-week RAM trial with `all` would show what that hides.
