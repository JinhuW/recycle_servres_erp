# "Page didn't load" is often a crashed renderer, and resume can't fix it

**Symptom.** More and more fleet workers show **Page didn't load** (`DEAD`,
`connect_failed`) in the ERP. Mark healthy and the auto-resume bring each one
back for about a minute, then it parks again until all 8 auto-tries are spent.

**What it actually is.** On 2026-12-02 all 9 parked workers had
`detail.error = "Page.goto: Page crashed"` and `browser_ok: false`. That is a
Chromium renderer crash, not a network or proxy failure. Every one of them ran
in a container that had been up 9–21 days (started Oct 29 to Nov 6). Workers
that got a fresh container recovered. Both stock and cloak engines crash.

**Why it never recovers.**
- `marketplace.py` `goto_url`: `Page crashed` matches neither `_CONNECT_ERRORS`
  nor `TimeoutError`, so it takes the generic path. That path retries the same
  dead `Page` every 5 s and parks it `connect_failed` at attempt 10.
- `facebook.py` `take_resume` only clears `_connect_failed`. The next task
  navigates the same crashed `Page`, which fails at once.
- `/healthz` stays healthy while parked, so nothing restarts the container.

**How to check.** Read `fleet_workers.detail->>'error'` for the
`connect_failed` rows. Don't trust the label. Cause of the crash (memory growth
over weeks in one tab?) is unconfirmed: check `dmesg` for OOM kills on the hosts.

**Fix direction.** On `Page crashed` / `Target crashed`, close the tab and open
`context.new_page()` in the same context (same cookies, no login), in both
`goto_url` and `take_resume`. Consider recycling the tab every N tasks.

## Update 2026-12-03: what makes the renderer crash

Weeks of uptime is not required. After moving accounts to CloakBrowser on
0.18.0, #47 crashed again within ~3.5 h ("Aw, Snap! Error code: SIGTRAP", after
two 60 s `Page.goto` timeouts).

One driver is proven: **an account whose Facebook UI language is not English.**
#129 and #160 show Facebook in Chinese (device locale is en-US; it is the
account's own language setting). `parse_listing` returns None on every item,
`get_listing_details` raises before `to_cache`, so every sweep re-opens the same
listings with no 5 s pause. Their renderers reached 4.4 GB and 2.6 GB in 4 h
(English workers: 0.3–0.7 GB), with 1,400–2,700 parse failures each.

To check a worker: `docker logs <c> | grep -c "get item details of listing"`,
and the largest `type=renderer` VmRSS in `/proc` for the container's pids.
Screenshot: `docker exec <c> python3 -c "from PIL import ImageGrab;
ImageGrab.grab(xdisplay=':99').save('/tmp/shot.png')"`.

Fix direction, in addition to the new-tab recovery above: cache (or back off)
a listing whose parse failed, and park or flag a worker whose pages are not in
English instead of letting it loop.
