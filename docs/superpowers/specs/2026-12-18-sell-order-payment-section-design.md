# Sell order Payment section

RS-725. Approved by the owner on 2026-12-18.

## Why

The sell order's side card knows only the RMB Flow, so an order the customer
paid into the Business Account looks unpaid. Managers need to tie either kind
of payment to the order from the order itself.

## Design

One **Payment** card replaces the RMB Flow and Bank payments cards.

- A manager gets the PO page's **RMB Flow | Business Account** switch.
  - RMB Flow: *Record receipt* (as before) and *Link existing*, a search over
    received entries that name no order. Linking makes the entry a Sale on this
    order, which clears its sign-off, as any such edit does.
  - Business Account: a search over unlinked, settled, incoming payments, with a
    confirm. Not offered on a Closed or archived order, which the API refuses.
- Bank payments and RMB entries are listed under it whichever side is selected,
  each with its own net. Both can sit on one order, several of each.
- The receiver reads *Business Account* when a live bank payment is linked,
  after any managers. The API sends it as `paidToBusiness`, so the page can
  translate it, and only to readers of Payments.
- Viewers see the sides their tabs open and no switch. Status never changes.

Non-goals: customer checkout links, linking refunds here, unlinking here (the
Payments page and the entry drawer do that).

## Approaches

1. **One card with the PO's switch and search (picked).** Reuses what managers
   know and both existing link endpoints.
2. Keep two cards and add a link button to each. Less code, but an unpaid-looking
   RMB card stays on bank-paid orders.
3. Link only from the Payments page. No work, and the gap the owner reported.

## Plan

1. `routes/sellOrders.ts`: `paidToBusiness` on list and detail; tests in
   `bank-transactions-targets.test.ts` and `access-view-grants.test.ts`.
2. `TxnLinkPicker`: the search-and-confirm list, out of `BankTxnLinkPicker`,
   which keeps the bank search and gains `kind: 'sale'`; `RmbReceiptLinkPicker`
   is the second user.
3. `SellOrderPaymentCard` in `pages/desktop/order/`, sharing the row list and
   the record preset with `AccountingCard`; `DesktopSellOrders` shows it and the
   receiver. Tests in `viewOnly.test.tsx`.
4. Drive it locally, then FEATURES, CHANGELOG, version, ticket.
