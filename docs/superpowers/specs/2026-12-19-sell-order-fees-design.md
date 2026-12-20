# Sell order shipping and fees

Status: proposed. Not approved, no ticket filed, nothing built.

## Ask

> There is some shipping fee may accociate with our sell order.
>
> Think of the best approach to link some potential fees.

## Why

A sell order records what the customer pays and nothing about what the sale
cost us to ship. The carrier's charge sits on the Payments page with no
outgoing link that fits: linking money out to a sell order files it as a
**refund** to the buyer (`POST /api/bank-transactions/:id/link`).

## Approaches

1. **Fee rows, each with an optional bank payment (recommended).** An order has
   any number of fees. A fee can be entered before the charge posts and linked
   later, and several fees on different orders can share one payment, so a
   carrier's combined bill splits. Costs a new table and a change to what
   "unlinked" means on Payments.
2. **A new `link_kind = 'fee'` on bank rows.** Least code, but a payment links to
   one order, so a bill covering three orders can't be filed, and a fee can't
   exist before its charge posts.
3. **`other_fees` + note on `sell_orders`, as POs have.** Simple, but one
   unexplained number with no link to the money, which is the part asked for.

## Design

Mockup (sample data, private to the owner):
https://claude.ai/artifact/DV6R78AskmCU1GupWWhy9r. It has **Sell order**, **Payments** and **Order list**
tabs.

**Sell order page.** A *Shipping and fees* card under the summary. Each fee has a
type (Shipping, Payment fee, Packing, Other), a USD amount and a note. A fee with
no payment shows *Link payment*; one with a payment shows its `PAY-n`. Picking a
payment fills an empty amount with what is left on it, and puts an exact match
first. The **split bar** shows how much of the bill this fee, other orders and
nobody has taken.

The summary gains *Shipping and fees* and *Net after fees*, only once there is a
fee. Net is in USD; a foreign-currency order uses its USD total.

**Payments drawer.** *File as sell order fees* splits a bill from its own side: pick
an order, type its share, repeat. The order field is the existing sell-order
search. *Ignore the rest* closes a bill whose remainder isn't for a sell order,
such as inbound labels.

**Order list.** Fees in muted text under the total. The Excel export gets a Fees
column.

### Visual plan

`apps/frontend/DESIGN.md` fixes the look, so this adds no colour, font or size.

- **Colour:** `--fg` for this fee's share of a bill, `--chart-out` for other orders,
  `--bg-elev` for what is left, `--warn-soft` for a fee still missing its payment,
  `--neg-strong` for Remove and errors. The accent stays out: fees are not profit.
- **Type:** Inter for words, JetBrains Mono for money and `PAY-n`.
- **Layout:** one 340px column. Name left, amount right, details beneath.
- **The one distinctive element** is the split bar, because dividing a bill is the
  only hard part of the task. Each share is also written out, so nothing depends on
  telling greys apart.

Changed on review: one action per row in place of three, which wrapped at 340px; a
fee is edited where it sits in the list; *Unlink* beside *Choose another payment*;
the missing-payment chip is itself the link button; an order's earlier share of the
same bill reads *Already on this order*.

### Rules

- The customer's total, the price import, sign-offs and the order's status never
  change because of a fee.
- Fees can be added in every status, Done and Closed included: carrier bills arrive
  late, and a deal that fell through may still have shipped. Not when archived.
- Fees save on their own, apart from the page's draft, and don't touch
  `sell_orders.updated_at`, so they can't conflict with an open edit.
- The fees on a payment can't exceed its total. The check runs under the payment
  lock, so two people can't both take the last $40.
- Only settled or pending outgoing USD payments. A payment that later fails or
  reverses keeps its fee, with a warning on the row.
- A payment with fees can't also be linked to a PO or sell order, marked a transfer,
  or put in an internal transaction. A payment already linked takes no fees.
- It leaves the Unlinked list when its fees add up to its total, or when the rest is
  ignored.
- `sellorders.view` sees fees. Payment details need `payments.view`. Writes need the
  same right as other sell-order edits; linking also needs the right to work Payments.

### Data

`sell_order_fees`: `id`, `sell_order_id` (cascade), `kind` (CHECK), `amount_usd
numeric(12,2) > 0`, `note`, `payment_id` → `bank_payments` (SET NULL), `created_by`,
`created_at`, `updated_at`. Indexes on both foreign keys.

## Where it touches

- `unlinkedFrag` / `openRowFrag` (`banktx/match.ts`) learn "fully covered by fees".
  The queue, tiles, Home count and ignore rules all read them.
- Every `isLinked` guard (`bankTx.ts`, `internalTx.ts`, `sync.ts`) needs the same
  check, or a payment could be both a fee and a PO cost. Auto-link and auto-ignore
  included.
- `mergePaymentsTx` moves fees to the kept payment. Leaving a payment leaves its fees
  behind, and is refused if what remains wouldn't cover them.
- `sell_order_events` gets `fee_added`, `fee_edited`, `fee_removed`.
- `GATE_RULES`, `docs/DATABASE.md`, `docs/FEATURES.md`, both i18n files, and
  `mcp_reader_grants()` if `erp:sql` should see the table.

## Decisions for the owner

1. **Profit.** Proposed: fees show on the order only. Dashboard and PO realized
   profit stay as they are. Counting them there means spreading each fee over the
   POs the units came from.
2. **Commission.** Proposed: unchanged. Purchasers are paid on buying margin, and
   shipping to a buyer isn't theirs.
3. **Who pays.** Proposed: fees are always our cost. Charging shipping to the
   customer changes the order total and is a separate feature.

## Out of scope

Buying labels, guessing which order a carrier bill belongs to, fees paid through the
RMB Flow, and fees in other currencies.
