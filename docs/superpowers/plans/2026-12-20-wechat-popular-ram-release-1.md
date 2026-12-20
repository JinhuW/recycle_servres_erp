# WeChat Popular RAM (release 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a daily word cloud of the RAM traders post about to Monitors ▸ WeChat, DDR5 and DDR4 on separate pages, grouped by brand + short code + speed + rank, over a history releases 2 and 3 can price from.

**Architecture:** A pure shared module turns each stored WeChat post item into quotes, keeping only what was stated (missing details stay null). The backend stores the day's quotes in one table when its last points batch lands; an hourly loop, which also runs after boot, builds any day not built at the current rules version (the back-fill). Missing details are filled in **at read time** from the 30 days before, so re-pushing a day never leaves another day's records stale.

**Tech Stack:** TypeScript, Hono, postgres.js, Postgres (16 locally, 18 in prod), React, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-19-wechat-ram-buying-prices-design.md` (this plan is its release 1; releases 2 and 3 get their own plans).

## Global Constraints

- Group = DDR generation + brand + capacity + short code + speed + rank + form (`server` | `pc`).
- A person counts once per word however often they post.
- Never compare prices across `RMB含税`, `RMB未税`, `RMB`, `USD`.
- Price-eligible bid: has a price, not `priceApprox`, tax not `含税`, condition neither faulty nor factory-new.
- Fill-in window 30 days; nine in ten or more must agree; at least 3 different traders must have stated the detail.
- Cloud: at most 60 words, at least 2 traders each; the list shows all.
- memtrade's push contract does not change.
- Brands stored as `Samsung`, `SK Hynix`, `Micron`, `CXMT`; ranks as `2Rx4`.
- UI strings through `useT()` in `i18n.tsx` and `i18n.zh.ts`; colors from existing tokens (`--wx-bid`, `--wx-ask`, `--fg-subtle`); read `apps/frontend/DESIGN.md` and the `dataviz` skill before Task 4.
- Comments say only why; no ticket numbers. Logging through `lib/log.ts`. Stage by explicit path.
- Tests: `cd apps/backend && npx vitest run tests/<file>` with `TEST_DATABASE_URL` from the main checkout's `.env` (never copy that file into a commit); `pnpm --filter recycle-erp-frontend test`.

## Review Focus

1. A day re-pushed with fewer posts: old quotes disappear with it. (Task 2)
2. A push that stops half-way: the page says the day isn't ready, never shows a partial ranking. (Tasks 2, 3)
3. One post naming two codes or makers ("SK/三星 64G EB2 PB0"): each code gets the right brand, neither gets both. (Tasks 1, 3)
4. The same code from two makers (CB1 Samsung DDR4, CXMT DDR5): never one word. (Task 1, 3)
5. A date with no DDR5 posts, or no report: an explained empty state, not a blank card. (Tasks 3, 4)

## Ticket (draft; written in Task 1)

**WeChat popular RAM by day, DDR5 and DDR4 pages** · story · P2

**Ask**, verbatim:

> In the wechat monitor. I would like to chekc the daily popular ram report. 类似于词云的图，DDR5 and ddr4 should be a speerate page. This is for daily. also i would like to create an long term tracking for each type of ram (by the short code) we can deciate how popular the short code is and decide the market recycle price.

> ultrathink the design plan for this. I hope this page can help me decide the best price stragey for purchasing

> use brand + shortcode + speed + rank

> for group

> You can use different subpage for better group

**Acceptance:** the Popular tab has DDR5 and DDR4 pages with their own addresses · words are sized by different traders, with buyers and sellers as options, and grouped by brand · posts missing speed or rank show as *not stated* · it opens on the newest full day · every stored day has a Popular page · the page says how many groups had 3+ buyers with a usable price in the last 7 days.

**Out of scope:** long-term pages (release 2), suggested prices and Apply (release 3), memtrade changes, a phone layout.

---

### Task 1: Read posts into quotes

**Files:**
- Create: `packages/shared/src/wechatRam.ts`; export it from `packages/shared/src/index.ts`
- Create: the ticket, with `scripts/ticket.sh new "WeChat popular RAM by day, DDR5 and DDR4 pages" --type story --priority P2`
- Test: `apps/frontend/src/lib/wechatRam.test.ts`

**Interfaces:**
- Consumes: `WechatPoint`, `WechatSide`, `WechatPriceBucket`, `decodeRamPart`, `ramShortCode`, `ramSpeedMts`.
- Produces:

```ts
export const WECHAT_RAM_RULES = 1; // bump when the reading rules change; every day is rebuilt
export type WechatRamDdr = 'DDR4' | 'DDR5';
export type WechatRamBrand = 'Samsung' | 'SK Hynix' | 'Micron' | 'CXMT';
export type WechatRamSpec = {
  ddr: WechatRamDdr | null; brand: WechatRamBrand | null; capacityGb: number; code: string;
  speed: number | null; rank: string | null; form: 'server' | 'pc' | null;
};
export type WechatRamQuote = WechatRamSpec & {
  senderId: string; side: WechatSide; lastAt: string; qty: number | null;
  price: number | null; bucket: WechatPriceBucket | null; usable: boolean;
};
export function readRamQuotes(p: WechatPoint): WechatRamQuote[];
/** One per trader, side, spec, bucket and `usable`: the newest. */
export function newestQuotes(quotes: readonly WechatRamQuote[]): WechatRamQuote[];

export type WechatRamFact = WechatRamSpec & { traders: number };
export function fillRamSpec(s: WechatRamSpec, facts: readonly WechatRamFact[]): { spec: WechatRamSpec; filled: boolean };
export function isFullSpec(s: WechatRamSpec): boolean;
export function ramSpecKey(s: WechatRamSpec): string; // full spec, or ddr|brand|capacity|code when not full
```

Rules for `readRamQuotes`:
- Codes come from `rowKeys` entries `code:<n>G <CODE>` (memtrade has already mended PBO→PB0). No code or no capacity → `[]`.
- A `partCodes` entry that `decodeRamPart` reads, after a leading `I` becomes `M` for `I321`/`I378`/`I393`/`I471`, sets brand, ddr, speed, rank and form, for the code `ramShortCode` gives it only. `Server` → `server`, other types → `pc`.
- Brands: 三星 Samsung, 海力士 SK Hynix, 镁光 Micron, 长鑫 CXMT. Exactly one of these → brand; none or several → null.
- Generation: speed ≥ 4800 DDR5; 2133–3200 DDR4; else `p.ddr` if DDR4/DDR5. The speed wins over `p.ddr`. DDR3 (or speed < 2133) → `[]`.
- Rank `2R4` → `2Rx4`. A rank ending `x4` means `server` when no form is stated.
- `usable` = the price-eligible rule, for either side. Faulty: `/坏|故障|不良|维修/`; factory-new: `/全新|原箱|原盒/` (拆新 is pulled stock and stays usable).

`fillRamSpec`, in the order brand, ddr, form, speed, rank: among facts with the same capacity and code that contradict no known field and state this one, take its value when the facts behind it hold ≥ 90% of `traders` and ≥ 3 in total. Each filled field narrows the next.

- [ ] **Step 1: Create and fill the ticket; commit it**
- [ ] **Step 2: Write the failing tests** (with a `point()` helper like the one in `apps/backend/tests/wechat-market.test.ts`)

```ts
it('reads brand, spec and code', () => {
  const [q] = readRamQuotes(point({ direction: 'buy', brands: ['海力士'], capacityGb: 32, speed: 2666, rank: '2R4', ddr: 'DDR4',
    partCodes: ['AFR'], rowKeys: ['code:32G AFR'], price: 750, currency: 'RMB', tax: null, condition: null }));
  expect(q).toMatchObject({ brand: 'SK Hynix', ddr: 'DDR4', capacityGb: 32, code: 'AFR', speed: 2666, rank: '2Rx4',
    form: 'server', price: 750, bucket: 'RMB', usable: true });
});
it('lets a part number fill what the post left out, mending I393', () => {
  const [q] = readRamQuotes(point({ brands: [], capacityGb: 32, speed: null, rank: null, ddr: null,
    partCodes: ['I393A4K40CB2-CTD'], rowKeys: ['code:32G CB2'] }));
  expect(q).toMatchObject({ brand: 'Samsung', ddr: 'DDR4', speed: 2666, rank: '2Rx4', form: 'server' });
});
it('reads generation from speed over the label', () =>
  expect(readRamQuotes(point({ speed: 2666, ddr: 'DDR5', rowKeys: ['code:32G CB1'] }))[0]!.ddr).toBe('DDR4'));
it('gives one quote per code and no brand when two makers are named', () => {
  const qs = readRamQuotes(point({ brands: ['三星', '海力士'], partCodes: ['EB2', 'PB0'], rowKeys: ['code:64G EB2', 'code:64G PB0'] }));
  expect(qs.map(q => [q.code, q.brand])).toEqual([['EB2', null], ['PB0', null]]);
});
it.each([[{ priceApprox: true }], [{ tax: '含税' }], [{ condition: '全新' }], [{ condition: '坏条' }], [{ price: null }]])(
  'keeps %o out of the price', o => expect(readRamQuotes(point({ tax: null, condition: null, ...o }))[0]!.usable).toBe(false));
it('keeps 拆新 usable', () => expect(readRamQuotes(point({ tax: null, condition: '拆新' }))[0]!.usable).toBe(true));
it('skips DDR3 and items without a code', () => {
  expect(readRamQuotes(point({ speed: 1600, ddr: 'DDR3' }))).toEqual([]);
  expect(readRamQuotes(point({ rowKeys: ['spec:64G 5600'] }))).toEqual([]);
});
it('keeps each trader\'s newest quote', () => {
  const a = { ...q0, price: 700, lastAt: '2026-12-18T01:00:00Z' }, b = { ...q0, price: 720, lastAt: '2026-12-18T05:00:00Z' };
  expect(newestQuotes([b, a])).toEqual([b]);
});
// fill: CB2 32G facts { Samsung DDR4 server 2666 2Rx4: 27 traders, speed 2933: 3 }
it('fills a detail nine in ten agree on', () => expect(fillRamSpec(bare, facts27v3).spec.speed).toBe(2666));
it('leaves it when they don\'t', () => expect(fillRamSpec(bare, facts26v4).spec.speed).toBeNull());
it('needs three traders', () => expect(fillRamSpec(bare, [{ ...full, traders: 2 }]).spec.rank).toBeNull());
it('never contradicts what was said', () =>
  expect(fillRamSpec({ ...bare, brand: 'CXMT' }, facts27v3).filled).toBe(false));
```

- [ ] **Step 3: Run** `pnpm --filter recycle-erp-frontend exec vitest run src/lib/wechatRam.test.ts`; expect FAIL (no module).
- [ ] **Step 4: Implement the module; run again**; expect PASS. Then `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(wechat): read RAM groups out of trading posts`

### Task 2: Store each day's quotes

**Files:**
- Create: `apps/backend/migrations/<next>_wechat_ram_quotes.sql` (0309 unless dev has taken it), `apps/backend/src/lib/wechatRam.ts`
- Modify: `apps/backend/src/routes/wechatMarket.ts` (end of the points transaction), `apps/backend/src/server.ts` (loops), `docs/DATABASE.md` (table, new column, *As of* line)
- Test: `apps/backend/tests/wechat-ram.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces: `buildRamDayTx(tx, date: string): Promise<number>`; `buildStaleRamDays(sql): Promise<number>` (days built); `startWechatRamLoop(sql): { stop(): void }`.

```sql
CREATE TABLE wechat_ram_quotes (
  report_date  DATE NOT NULL REFERENCES wechat_market_days(report_date) ON DELETE CASCADE,
  sender_id    TEXT NOT NULL,
  side         TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  ddr          TEXT CHECK (ddr IN ('DDR4', 'DDR5')),
  brand        TEXT,
  capacity_gb  INT NOT NULL,
  code         TEXT NOT NULL,
  speed        INT,
  rank         TEXT,
  form         TEXT CHECK (form IN ('server', 'pc')),
  bucket       TEXT,
  usable       BOOLEAN NOT NULL,
  price        NUMERIC(14,2),
  qty          INT,
  last_at      TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX wechat_ram_quotes_key ON wechat_ram_quotes
  (report_date, sender_id, side, ddr, brand, capacity_gb, code, speed, rank, form, bucket, usable) NULLS NOT DISTINCT;
CREATE INDEX wechat_ram_quotes_code_idx ON wechat_ram_quotes (code, capacity_gb, report_date);
-- The reading rules the day's quotes were built with; NULL until they are.
ALTER TABLE wechat_market_days ADD COLUMN ram_rules INT;
```

- `buildRamDayTx` reads the day's points, deletes its quotes, inserts `newestQuotes(points.flatMap(readRamQuotes))` through one `jsonb_to_recordset` parameter, and sets `ram_rules = WECHAT_RAM_RULES`. The caller holds the day's row lock.
- The points route calls it in its transaction once `stored_points >= point_count`.
- `buildStaleRamDays` takes days with `ram_rules IS DISTINCT FROM` the constant and all points stored, newest first, one transaction each, locking the day row `FOR NO KEY UPDATE` and rechecking under the lock. A failing day is logged and skipped. The loop runs 30 s after boot, then hourly: an old instance still draining can take a push without building it.
- Leave the new table out of `mcp_reader_grants()`.

- [ ] **Step 1: Write the failing tests** (reuse the push helpers' shape from `wechat-market.test.ts`)

```ts
it('builds the day when its last batch lands, not before');            // pointCount 2: 0 quotes after one point, >0 after two; ram_rules null, then 1
it('replaces the quotes when the day is pushed again');                 // second push with one post: only its quote is left
it('stores one quote per trader and spec, the newest');                 // same sender at 700 then 720: one row, 720
it('keeps unstated details null and dedupes them');                     // two posts without speed or rank: one row
it('back-fills a stored day once');                                     // ram_rules = NULL and quotes deleted: returns 1, then 0
it('leaves a half-pushed day alone');                                   // stored 1 of 2: returns 0
```

- [ ] **Step 2: Run** `npx vitest run tests/wechat-ram.test.ts`; expect FAIL.
- [ ] **Step 3: Implement migration, lib, route call and loop.**
- [ ] **Step 4: Run** `npx vitest run tests/wechat-ram.test.ts tests/wechat-market.test.ts`; expect PASS.
- [ ] **Step 5: Update `docs/DATABASE.md`; commit** `feat(wechat): keep each day's RAM quotes by trader`

### Task 3: Popular endpoint

**Files:**
- Modify: `apps/backend/src/lib/wechatRam.ts`, `apps/backend/src/routes/wechatMarket.ts`, `packages/shared/src/wechatRam.ts`
- Test: `apps/backend/tests/wechat-ram.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces: `GET /api/wechat-market/days/:date/popular?ddr=DDR4|DDR5` (covered by the existing `wechat.view` rule), answering:

```ts
export type WechatRamPrice = { bucket: WechatPriceBucket; median: number; traders: number };
export type WechatRamWord = WechatRamSpec & {
  key: string; stated: boolean;              // false = the code's "speed or rank not stated" word
  traders: number; buyers: number; sellers: number;
  bid: WechatRamPrice | null; ask: WechatRamPrice | null;
};
export type WechatRamPopular = {
  date: string; ddr: WechatRamDdr; ready: boolean;
  words: WechatRamWord[];                    // most traders first, then buyers, then key
  unplaced: number;                          // traders whose posts give no generation, even after filling
  coverage: { groups: number; priced: number }; // full groups in the 7 days to `date`; those with 3+ usable bidders in one bucket
};
```

- Facts: quotes of the 30 days ending `date`, grouped by spec, `traders` = distinct senders; loaded for the codes the 7 days use.
- Fill each quote, then group by `ramSpecKey`. Not-full quotes become the code's `stated: false` word, with speed, rank and form null and **no bid or ask**.
- `traders` is distinct senders over both sides. Bid/ask: each trader's newest usable price in the bucket with most traders; drop those 2.5× off the median, then take the median again.
- 400 for a bad date or `ddr`; 404 for no day; `ready: false` with no words when `ram_rules` isn't current.

- [ ] **Step 1: Write the failing tests**

```ts
it('counts a trader once, on both sides');            // wxid_a buys ×3 and sells, wxid_b buys: traders 2, buyers 2, sellers 1
it('splits one code by speed and by rank');           // AFR 32G 2400 and 2666: two words, bids 680 and 750
it('keeps CB1 Samsung DDR4 and CXMT DDR5 apart');     // each page has one CB1 word with its own brand
it('brands each code of a two-maker post');           // facts: 3 traders EB2 SK Hynix, 3 PB0 Samsung; "SK/三星" post joins both
it('shows a post without speed as not stated, unpriced'); // 2400 and 2666 both traded: stated false, bid null
it('never mixes price buckets');                      // two RMB 700/720, one USD 95: bucket RMB, median 710
it('counts groups with three priced bidders in seven days'); // 3 bidders over 3 days: priced 1; move one to day 8: priced 0
it('answers ready false for a half-pushed day, 404 for none, 400 for ddr=DDR3');
it('refuses a user without wechat.view');
```

- [ ] **Step 2: Run; expect FAIL. Step 3: Implement. Step 4: Run; expect PASS**, plus `npx vitest run tests/access-gate.test.ts`.
- [ ] **Step 5: Commit** `feat(wechat): rank each day's popular RAM`

### Task 4: Popular tab

**Files:**
- Create: `apps/frontend/src/pages/desktop/WechatPopular.tsx`, `apps/frontend/src/lib/wechatPopular.ts`, `apps/frontend/src/lib/wechatPopular.test.ts`
- Modify: `DesktopWechat.tsx` (tab after Price board), `lib/wechatMarket.ts` (`wechatApi.popular(date, ddr)`), `lib/preferences.tsx` and `apps/backend/src/preferences.ts` (`'wechat.ddr': 'DDR4' | 'DDR5'`), `styles/facebookPool.css`, both i18n files

**Interfaces:**
- Consumes: Task 3's types.
- Produces: `cloudWords(words, by: 'traders' | 'buyers' | 'sellers'): { brand: WechatRamBrand | null; words: (WechatRamWord & { size: number; lean: 'buy' | 'even' | 'sell' })[] }[]`; `<PopularTab date ddr onDdr />`.

- Address: `/wechat/<date>?view=popular&ddr=ddr5`. Without `ddr`, the saved preference, else DDR5. With no day in the address the tab shows the newest day that isn't partial.
- `cloudWords`: words with ≥ 2 traders and ≥ 1 in the chosen measure, top 60, brand blocks by total, biggest first. `size` is 14–44 px by square root of the measure. `lean`: buyers ≥ 60% of buyers + sellers → `buy`, ≤ 40% → `sell`.
- Each word is a `<button>` (code + capacity, with "2666 · 2Rx4" or *speed or rank not stated* below, and *PC* for `pc`) whose accessible name carries its counts. Hover or focus shows a card with buyers, sellers, bid, ask; a click pins it. Group pages arrive in release 2.
- A Cloud / List switch; the list is a sortable table of every word. Under it: "In the last 7 days, {priced} of {groups} {ddr} groups had 3 or more buyers with a usable price", and the unplaced count when above 0.
- States: loading skeleton; not ready ("This day's posts are still arriving"); no posts for this generation.

- [ ] **Step 1: Write failing tests for `cloudWords`**: drops single-trader words; caps at 60; `size` 44 for the largest and 14 ≤ the rest; sizing by sellers drops buyer-only words; lean at 60/40; brand blocks ordered by total. Run; expect FAIL.
- [ ] **Step 2: Implement helper, tab, styles and strings.** Run `pnpm --filter recycle-erp-frontend test` and `pnpm typecheck`; expect PASS.
- [ ] **Step 3: Drive it in the browser** (`verify` skill): push two days through the real push route with a local service client; check both pages, size switch, hover, keyboard focus, pin, list sort, day change keeping the tab, reload, Chinese, dark theme, 1440 and 1024 px, the not-ready and empty states. Keep screenshots out of the repo.
- [ ] **Step 4: Commit** `feat(wechat): popular RAM word cloud, DDR5 and DDR4`

### Task 5: Ship

**Files:** `package.json`, `CHANGELOG.md`, `docs/FEATURES.md` (WeChat market bullet), `docs/superpowers/specs/2026-12-19-wechat-ram-buying-prices-design.md`, the ticket.

- [ ] **Step 1:** Merge `origin/dev`; renumber the migration and version if taken. Minor version bump, changelog section, FEATURES entry.
- [ ] **Step 2:** Run `pnpm typecheck`, `pnpm build`, and the backend and frontend suites; expect all green.
- [ ] **Step 3:** PR to `dev`, squash-merge on green. On the dev ERP, check that stored days were built (log line) and the page opens.
- [ ] **Step 4:** Release `dev` to `main` on green, tell the owner, close the ticket.
- [ ] **Step 5:** In production, read the 7-day count for both generations over the last four weeks, and spot-check Dec 18: 32G AFR shows 2400 and 2666 as separate words, and Samsung and CXMT CB1 are apart. **Report the counts to the owner before planning release 2.**
