# Sell order fees

Status: approved by the owner on 2026-12-19, built as RS-732.

## Ask

> There is some shipping fee may accociate with our sell order.
>
> Think of the best approach to link some potential fees.

After the first mockup:

> not only the shipping fee. May other fees.
>
> Pls also add a prompt dislog and inclue a note for the fees as well.

After the second:

> The payment can be link or create when we add the fees. You can consider the fee
> here are type of paymemts

After the third:

> I think we can reuse the RMB flow create page. Just add an apporach to add as a fee.

## Why

A sell order records what the customer pays and nothing about what the sale
cost us: shipping, processing, customs and so on. Neither book has a place for
it. The RMB Flow has no kind for it, and linking outgoing bank money to a sell
order files it as a **refund** to the buyer (`POST /api/bank-transactions/:id/link`).

## Approaches

1. **A fee is a payment (recommended).** Recording one uses the RMB Flow's own
   entry form with a new kind, **Fee**. A bank payment that already exists is
   linked instead, and can be shared between orders. There is no separate fee
   record to keep in step with the money.
2. **A fee record on the order that links or creates a payment**, with its own
   dialog. This was the previous draft. It repeats the RMB Flow form, and the fee
   and its entry can disagree. Dropped on the owner's comment.
3. **`other_fees` + note on `sell_orders`, as POs have.** One unexplained number
   with no link to the money.

## Design

Mockup (sample data, private to the owner):
https://claude.ai/artifact/DV6R78AskmCU1GupWWhy9r, with **Sell order**, **RMB Flow**,
**Payments** and **Order list** tabs.

**The RMB Flow form** (`EntryDialog.tsx`, `PhAccountingSheet.tsx`, both on
`useAccountingEntryForm`). *For* gains **Fee**. Choosing it shows the existing
sell-order picker and one new field, **Fee type**: Shipping, Payment processing,
Marketplace, Packing, Customs and duty, Insurance, Testing and repair, or Other,
which asks for a name. Amount, currency, date, method, Paid by, counterparty,
screenshots and note are the form's own. Under the amount it says what the fee comes
to in dollars on the order.

**Sell order page.** A *Fees* card under the summary lists each fee with its type,
dollar amount, full note and payment number. It has two buttons:

- **Record fee** opens that same form with Fee and this order already set, the way
  the order's payment card opens it for a receipt.
- **Link payment** is for money already on a book: an outgoing bank payment
  (`PAY-n`), or an RMB entry of kind Other (`AC-n`), which becomes a Fee entry. It
  asks for fee type, payment, this order's share and a note. The **split bar** shows
  how much of a bank payment this fee, other orders and nobody has taken.

*Edit* opens whichever form the fee came from. The summary gains *Fees* and *Net
after fees* once there is a fee, in USD.

**Payments.** A bill filed as fees names its orders and what is left of it, in the list and
the drawer. Shares are added, edited and removed on each order. *Ignore* closes a bill whose
remainder isn't for a sell order.

**Order list.** Fees in muted text under the total, and a Fees column in the Excel
export.

### Visual plan

`apps/frontend/DESIGN.md` fixes the look, so this adds no colour, font or size. Fee
type uses the form's own `.acct-kinds` buttons. The one new element is the split bar:
`--fg` for this fee, `--chart-out` for other orders, `--bg-elev` for what is left,
with every share also written out.

### Rules

- The customer's total, the price import, sign-offs and the order's status never
  change because of a fee.
- Fees can be added in every status, Done and Closed included, but not when the order
  is archived.
- A fee entry behaves like any other: it moves the payer's balance, joins the review
  queue, and is voided, not deleted. Voiding it takes the fee off the order. Received
  instead of Paid is a fee refunded to us, and lowers the total.
- **A fee is not a receipt.** Fee entries stay out of the order's received total, its
  payment receiver and its RMB payment rows.
- **A fee has no expected figure.** The form must not fill the amount with the order's
  total, and the 2% mismatch flag and Review mode's record check don't apply.
- An RMB fee's dollar amount uses the entry's own rate, or the FX ledger's rate on its
  date. A dollar entry's is the amount entered.
- Only settled or pending outgoing USD bank payments take fees. Shares can't exceed the
  payment; the check runs under the payment lock. One that later fails or reverses
  keeps its fee with a warning.
- A payment with fees can't also be linked to a PO or sell order, marked a transfer, or
  put in an internal transaction, and the reverse. It leaves the Unlinked list when
  its shares add up to its total or the rest is ignored.
- `sellorders.view` sees type, amount and note. Payment details need that book's
  key (`rmb.view` or `payments.view`), and each button needs the right to work in its book.

### Data

- `accounting_entries`: `kind` gains `fee`, which takes `sell_order_id` (two CHECKs
  change). New `fee_type` (CHECK, set exactly when the kind is `fee`) and `fee_name`
  (required for `other`).
- `bank_payment_fees`: `id`, `payment_id` → `bank_payments` (RESTRICT, so a merge has
  to move them), `sell_order_id` (cascade), `fee_type`, `fee_name`, `amount_usd
  numeric(12,2) > 0`, `note`, `created_by`, `created_at`, `updated_at`. Indexes on
  both foreign keys.

## Where it touches

- `ACCOUNTING_KINDS`, `KIND_TARGET`, `KIND_DEFAULT_DIRECTION` and `accountingChecks`
  (`packages/shared/src/accounting.ts`); the page's filters and totals follow the list.
- `routes/accounting.ts`: `validateFields`, `EDITABLE`, the create and edit writes, a
  `fee` lens with no figure in `LENS_OF` / `findTargets`, and `recordedFrag`'s `so` case,
  which today counts every entry on the order.
- `lib/accountingForm.ts`: `pickTarget`, `initialForm`, `orderAmount` and `formMismatch`
  must not read a fee's target amount. `AccountingCard.tsx` and `SellOrderPaymentCard.tsx`
  leave fees out.
- `unlinkedFrag` / `openRowFrag` / `isLinked` (`banktx/match.ts`) and every guard that
  uses them (`bankTx.ts`, `internalTx.ts`, `sync.ts`), auto-link and auto-ignore included.
- `mergePaymentsTx` moves shares to the kept payment. Leaving a payment is refused if
  what remains wouldn't cover its shares.
- The MCP tools' kind list (`mcp/tools/bridged.ts`), `GATE_RULES`, sell order history,
  `docs/DATABASE.md`, `docs/FEATURES.md` and both i18n files. `bank_payment_fees` stays off
  `mcp_reader_grants()`, so `erp:sql` can't read it.

## The owner's decisions

> 1. Only in so
> 2. This update only in the sell order
> 3. yes

1. **Profit.** Fees show on the sell order only. Dashboard and PO realized profit stay as
   they are.
2. **Commission.** Unchanged. The answer also narrows the change to the sell order, so the
   draft's bill-splitting screen on the Payments drawer was dropped.
3. **Who pays.** Fees are always our cost, never charged to the customer.

## Out of scope

- Splitting a bill from the Payments page.
- A fee with no payment of its own: one expected but not yet paid, or one PayPal kept
  back from the customer's payment. The previous draft had both; a fee is now always
  a payment.
- Buying labels, guessing which order a carrier bill belongs to, and bank fees in
  currencies other than USD.
