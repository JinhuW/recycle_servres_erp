# WeChat RAM popularity and buying prices

Status: approved by the owner on 2026-12-20, with Apply by a manager's click and
setting max buy only. Release 1 (Popular) shipped as 1.532.0.

## Why

The owner wants Monitors ▸ WeChat to help decide **what to pay when buying
RAM**: which modules the China market wants, how that is changing, and the
highest price that still leaves the target margin. Today the page shows one
day at a time and feeds no price.

In the owner's words:

> I would like to chekc the daily popular ram report. 类似于词云的图，DDR5 and
> ddr4 should be a speerate page. This is for daily. also i would like to create
> an long term tracking for each type of ram (by the short code) we can deciate
> how popular the short code is and decide the market recycle price.

> I hope this page can help me decide the best price stragey for purchasing

> use brand + shortcode + speed + rank / for group / You can use different
> subpage for better group

## What the data says

Read from production on 2026-12-19 (reports since 2026-10-21).

1. **Speed and rank change the price.** On Dec 18 buyers bid ¥650–690 for SK
   hynix 32G AFR at 2400 and ¥750–780 at 2666. The same day 16G AFR was bid
   ¥220–230 as 2R4 and ¥330 as 2R8. A price per short code alone is wrong.
2. **WeChat bids track what we get paid.** Middle bid of the 7 days before each
   order was created, by short code only, against our price:

   | Sale | Module | Our price | WeChat bid |
   | --- | --- | --- | --- |
   | SO-4100, Nov 7 | 32G BB1 | ¥1,152 | ¥1,160 |
   | SO-4113, Dec 15 | 32G BB1 | ¥860 | ¥810 |
   | SO-4115, Dec 15 | 16G BB1 | ¥350–395 | ¥370 |
   | SO-4114, Dec 15 | 32G BB2 | ¥770 | ¥855 |
   | SO-4106, Dec 4 | 16G AFR 2R8 | ¥450 | ¥360 (mixed ranks) |
   | SO-4100, Nov 7 | 16G AFR 2R4 | ¥306 | ¥520 (mixed ranks) |

   Within about 10% where a code has one rank or near prices; far off where
   ranks are mixed. The owner's grouping is what fixes the last two.
3. **A falling market eats the margin.** 32G CB2, BB1 and BB2 bids fell 28–30%
   in the last four weeks. Replaying 45 buying days across the three at our usual rule
   (market price × 90%, then the 30% target margin) and selling four weeks
   later left about 15%, not 30%. With no 90% cushion it left 6%.
4. **No trend rule tested fixes that.** Adding the recent weekly fall to the
   rule left 16% against 15%: the drop sped up after the buying dates. Three
   sibling codes in one falling market is a small test.
5. **Popularity did not predict price.** After buyers dropped by 40% or more,
   bids fell 27% over four weeks, against 24% otherwise. Popularity says how
   easily a module will sell, not where its price is going.
6. **Codes collide between makers.** CB1 is a Samsung DDR4 die and a CXMT
   (长鑫) DDR5 one; memtrade's 32G CB1 line mixes them and flips generation.
7. **Posts leave things out.** Many bids give no speed or rank ("760找32g/CB2/BB2").
8. **DDR5 bids rarely carry a price.** 64G PB0 on Dec 18 had 12 buyers and one
   priced bid. DDR5 gets popularity and history; often it will get no price.

## Goals

- See each day's popular RAM at a glance, DDR5 and DDR4 on their own pages.
- Follow each module group's popularity, bids and asks over months.
- Give a buying price per group with its reasoning visible, and put it into
  Market values in one click, so buyers see it where they enter a purchase.

## Non-goals

- Changing Market values automatically, or the 30% target margin.
- Any change to memtrade. Everything comes from the posts it already sends.
- A phone layout, alerts, forecasts beyond the rule below, a deal calculator.
- New short-code schemes for our own parts (see *Limits*).

## Must not happen

- A price shown without enough bids behind it.
- Quotes with different tax or currency compared or averaged.
- A guess presented as a fact: filled-in details and trends are labelled.
- One loud trader making a module look popular.

## Owner's decisions

- A **group** is brand + short code + speed + rank. Capacity and DDR
  generation are always part of it too, as on the vendor bid sheet. So is
  server or desktop/laptop (my call): the bid sheet splits them, and on Dec 18
  one buyer bid ¥340 for 16G AFR server and ¥300 for desktop/laptop.
- DDR5 and DDR4 are separate pages; more sub-pages are welcome.

Also decided (2026-12-20): prices are **suggested and applied by a
manager's click**, not automatic, and Apply sets **max buy only** (see *Apply*).

## Pages

Two new tabs after *Price board*, each with DDR5 and DDR4 sub-pages that have
their own address. DDR5 opens first; the page remembers the last one used.

### Popular (daily)

```
Popular    [DDR5] [DDR4]      Size by: (Traders) Buyers Sellers     ‹ Dec 18 ›
┌───────────────────────────────────────────────────────────────────────────┐
│ Samsung        CB2 32G          BB1 32G      MB2 64G                      │
│                2666 · 2R4       2400 · 2R4   2933 · 2R4                   │
│ SK hynix   AFR 32G    CJR 64G    CJR 32G      AFR 16G     AFR 16G         │
│            2666·2R4   3200·2R4   2666·2R4     2400·2R8    2133·2R4        │
└───────────────────────────────────────────────────────────────────────────┘
 ■ mostly buyers   ■ balanced   ■ mostly sellers
```

- A word cloud in blocks by brand, biggest first within each. The word is the
  short code and capacity, with speed and rank under it.
- Size is the number of different people who posted it that day; a person
  counts once however often they post. The switch sizes by buyers or sellers.
- Color uses the page's existing buy and sell colors. Size and color are also
  written out: hover or focus shows buyers, sellers, middle bid and ask.
- Up to 60 groups, at least two people each; a list view shows all of them.
- It follows the page's day picker and opens on the newest **full** day. A day
  in progress can be picked and carries its *So far* mark.
- Clicking a word opens the group's page.

### Buying prices (long term)

```
Buying prices  [DDR5] [DDR4]   Period: (1 week) 4 weeks 12 weeks     Search
Module                       Buyers   Sellers  Bid     4 weeks  You hold  Max buy now → Suggested
Samsung 32G BB2 2666 2R4     #3 ▲2    9        ¥770    −28%     62 @ $81  $72 → $58    [Review]
SK hynix 16G AFR 2400 2R8    #8 ▼1    4        ¥330    −31%     0         $47 → …      [Review]
Samsung 64G PB0 5600 2R4     #1       25       —       —        12        Not enough bids
```

(Sample figures; only BB2's bid, fall and prices are worked from real data.)

- Ranked by different buyers over the period, with the move against the period
  before. Periods are whole weeks, because Sundays are very quiet. Every column
  sorts, and search works as on the price board.
- *You hold* is units on the shelf and their average cost.

A **group page** (own address) opens from either tab:

- Bid and ask per day, with **our own sales** of that group as points on the
  same chart, so the owner can judge how far to trust the bids.
- Buyers and sellers per week.
- How the suggested price was worked out, line by line (below).
- The bids it used: who, when, price and the original message.
- What else is asked for under that code with no speed or rank given.

## The buying price

Worked example: Samsung 32G BB2 (2666, 2R4), Dec 18, ¥1 = $0.149.

```
Market bid            ¥770    middle of each buyer's newest bid, last 7 days
In dollars            $114.73
Normal market         × 90%   = $103.26  → pay up to $72.28
If the fall goes on   × 72%   = $82.61   → pay up to $57.83   ← suggested
                      (−8% a week, 4 weeks until it sells)
Target margin 30%
```

1. **Market bid.** The middle of each different buyer's newest priced bid for
   the group over the last 7 full days, within one price basis (the one with
   the most buyers). Bids 2.5 times off the middle are dropped. At least
   **3 different buyers**, or the page says *Not enough bids* and offers none.
   Left out of the price, though still counted as buyers (my calls):
   tax-included (含税) bids, because our sales line up with bids that state no
   tax; masked prices ("7XX"); and bids for faulty or factory-new modules,
   because we sell tested used stock.
2. **Normal price.** Market bid × the cushion. The cushion is 90%, the percent
   *Sync to Market* starts from, so a steady market gives the price the team
   would set today.
3. **Falling price.** Market bid × (1 + weekly change) ^ weeks to sell. Weekly
   change is the worse of the last 2 and last 4 weeks, each end measured by
   rule 1. Rising counts as zero: the page never suggests paying more because
   a price is climbing. If neither can be measured, the page says *Trend
   unknown* and uses the normal price.
4. **Weeks to sell.** The middle time from our purchase to the sell order, over
   the last six months, by units. A group with fewer than 5 sold lots uses the
   figure for all RAM of its generation; with none of that either, 4 weeks.
5. **Suggested** is the lower of the two, less the target margin.

Both prices are always shown. The rule limits losses in a steady fall; it
does not foresee a faster one, and the page says so beside the figure.

The cushion, minimum buyers and weeks to sell (blank = measured) are edited on
the page's Settings tab by a manager.

### Apply

*Review* opens a dialog listing every Market values part in the group, with its
current and new max buy. The manager can untick parts or change the price, then
confirms. If the figures changed since the dialog opened, it refuses and reloads.

Apply sets the part's **max buy** and nothing else (decided).
Today max buy is worked out from the market price, and that same price is the
suggested sell price on a purchase, which projected profit and commission use.
Writing a cautious price there would lower those too, and the next finished sale
could overwrite it. So the WeChat max buy is stored on its own:

- Market values and the purchase form show it as max buy, marked *WeChat* with
  its date. The market price and suggested sell price stay as they are.
- It lasts 14 days (my call), then max buy goes back to the usual calculation,
  so an old price can't linger in a moving market. A new Apply replaces it.
- One click undoes the whole Apply.

## Putting a post in a group

1. **A full part number wins.** It is read for brand, code, capacity, speed
   and rank where its scheme gives them. Traders' "I393A4K40CB2" is M393….
2. Otherwise use what the post states. Brand names map to ours (三星 Samsung,
   海力士 SK hynix, 镁光 Micron, 长鑫 CXMT). For a server brand with a chip
   maker (华为/长鑫), the chip maker is the brand.
3. **Generation:** as stated; else from speed (up to 3200 DDR4, 4800 and up
   DDR5). memtrade's merged line is never used for it.
4. **A missing detail is filled in only when there is one possibility:** the
   last 30 days' posts that state it agree, nine in ten or more, for that code
   and capacity, and at least 3 different people stated it (my call: few DDR5
   posts state everything, so asking for complete posts would fill almost none). Otherwise the post goes under the code as *not stated*: it counts
   for the code on the group page, and never toward a group's price or rank.
   *Popular* shows it as its own word, marked *speed or rank not stated*, so a
   wanted code is never missing. Condition, tax and masking are kept from
   release 1.
5. A post naming several speeds or codes counts once for each.
6. Posts with no short code stay on the price board as today.

Filled-in bids may support a price; the group page marks them.

## Approaches

**How prices reach purchasing**

1. **Suggest, manager applies (recommended).** One click per group; a person
   sees the bids first. Needed because bids are thin and sometimes misread
   ("175" read as yuan on Nov 12).
2. Show only. No risk, but prices get retyped part by part.
3. Automatic daily. No work, but one bad day changes what buyers pay.

**Where the long-term figures come from**

1. **One small record per trader, group, side and day, kept by the ERP
   (recommended).** Built when a day's posts finish arriving and from the
   stored days once. Different people can then be counted over any period.
2. Read the raw posts each time. Nothing new to store, but every page view
   scans months of posts, and it slows as history grows.
3. Have memtrade send it. Smaller ERP change, but it is another project, it
   groups by code only, and old days would have to be resent.

## Delivery

Three releases, each useful alone: **(1)** grouping, history and *Popular*;
**(2)** *Buying prices* and group pages, without Apply; **(3)** suggested
prices and Apply.

Before release 3, replay the finished rule over every stored day and group and
add the result here: how close market bids were to our sales, and the margin
the rule would have left. If it does worse than the normal price, the falling
price ships as information only and the suggestion is the normal price.
"Worse" is judged on how far each price sat from the bid at the time of sale,
since the lower price always leaves more margin: the falling price must cut the
average error by at least a fifth (my call). The replay also reports how often
it would have offered less than needed to keep the target margin, as those are
purchases we could have lost.

Release 1 also counts how many groups reach three priced buyers a week. If few
do, the owner sees that count before release 2 is built.

Done means: the six sales above, grouped the new way, are shown with their new
bids; CB1 no longer mixes makers; a re-pushed day replaces its records; Apply
then Undo leaves Market values as it was; and all pages are driven in a browser.

## Limits

- Our Micron, SK hynix DDR5 and CXMT parts have no usable short code in Market
  values, so those groups are tracked but can't be applied at first.
- Bids are asking prices to buy, mostly for tested stock, not closed deals.
- Two accounts of one company count as two people.

## Left to the builder

Table and route names, cloud layout, chart drawing, caching, and how the
first fill of stored days runs, within the repo's conventions. Viewing needs
the WeChat page's access; Apply, Undo and settings need a manager.
