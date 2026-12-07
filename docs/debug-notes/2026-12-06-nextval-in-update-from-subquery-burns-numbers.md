# `nextval()` in an `UPDATE … FROM (subquery)` can skip numbers

**Symptom.** In `bank-payments.test.ts`, the re-sync test sometimes gave a new
transaction `TX-<max+2>` instead of `TX-<max+1>`. It failed about two runs in
three and passed in isolation, so it looked like a race.

**Cause.** The numbering trigger (`bank_transactions_number()`, migration 0297)
read like this:

```sql
UPDATE bank_transactions bt SET txn_no = n.no
FROM (SELECT id, nextval('seq') AS no FROM … WHERE txn_no IS NULL) n
WHERE bt.id = n.id;
```

The planner can put the subquery on the inner side of a nested loop. It then
rescans the subquery, and `nextval()` runs again on every rescan. The values
those rescans draw are never stored, so they are lost. Whether that happens
depends on the plan, which depends on table statistics, and that is why the
test failed only some of the time. Nothing raced.

**Fix.** Draw the numbers in a `WITH n AS MATERIALIZED (…)` CTE. A
materialized CTE is evaluated exactly once, and the `UPDATE` joins against
what it stored. The migration's backfill got the same change.

**Rule.** Any volatile function whose result is kept (`nextval`,
`gen_random_uuid`, `clock_timestamp`) belongs in a `MATERIALIZED` CTE when its
query is joined back to a table. Don't call it in a subquery the planner might
scan more than once.
